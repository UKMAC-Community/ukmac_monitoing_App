import { computed, inject, Injectable, signal } from '@angular/core';

import { WorkbookFormulas } from '@shared/formula/sheet-formulas';
import { parseLinkSource, todayIso } from '@shared/sheet/columns';
import { Api, errorText } from './api';
import type { CellChange, Cells, Column, Dashboard, Row, Sheet, SheetWithRows, Workbook } from './models';
import { Toasts } from './toast';

/**
 * The open MAC: its tables and their rows, kept in memory while it's open.
 * Every change goes to the backend straight away (like a Google Sheet: there's
 * no Save button) and shows here at once. In the server version the backend
 * sends it to the server first; when it is refused, what is shown is read again
 * from the copy on this computer (which the backend has brought up to the
 * server's on a conflict), not put back as it was.
 */
@Injectable({ providedIn: 'root' })
export class WorkbookStore {
  private readonly api = inject(Api);
  private readonly toasts = inject(Toasts);

  readonly workbook = signal<Workbook | null>(null);
  readonly loading = signal(false);
  readonly saving = signal(0);
  /** Goes up on every saved change (the Power BI file follows it). */
  readonly version = signal(0);

  readonly mac = computed(() => this.workbook()?.mac ?? null);
  readonly sheets = computed(() => this.workbook()?.sheets ?? []);
  readonly formulas = computed(() => new WorkbookFormulas(this.sheets(), todayIso()));

  /** The tables under their headings, in order. */
  readonly headings = computed(() => {
    const groups = new Map<string, SheetWithRows[]>();
    for (const sheet of this.sheets()) {
      const list = groups.get(sheet.heading) ?? [];
      list.push(sheet);
      groups.set(sheet.heading, list);
    }
    return [...groups.entries()].map(([heading, sheets]) => ({ heading, sheets }));
  });

  async load(macId: number) {
    if (this.workbook()?.mac.macId !== macId) this.workbook.set(null);
    this.loading.set(true);
    try {
      this.workbook.set(await this.api.getWorkbook(macId));
    } catch (error) {
      this.toasts.error(errorText(error));
      this.workbook.set(null);
    } finally {
      this.loading.set(false);
    }
  }

  async reload() {
    const mac = this.mac();
    if (mac) await this.load(mac.macId);
  }

  /**
   * Reads the open MAC again from the copy on this computer, quietly: no loading state, and the screen keeps what it shows
   * when the copy can't be read. The workbook is only replaced when something in it changed (a pull that brought nothing
   * leaves the screen as it is). Returns whether it changed.
   */
  async refreshFromCopy(): Promise<boolean> {
    const mac = this.mac();
    if (!mac) return false;
    let fresh: Workbook;
    try {
      fresh = await this.api.getWorkbook(mac.macId);
    } catch {
      return false;
    }
    const now = this.workbook();
    // Another MAC opened (or none) meanwhile: that one is not touched.
    if (!now || now.mac.macId !== fresh.mac.macId) return false;
    if (JSON.stringify(now) === JSON.stringify(fresh)) return false;
    this.workbook.set(fresh);
    return true;
  }

  sheet(sheetId: number) {
    return this.sheets().find((sheet) => sheet.sheetId === sheetId) ?? null;
  }

  linkOptions(column: Column): string[] {
    return column.type === 'link' ? this.formulas().linkOptions(parseLinkSource(column.source)) : [];
  }

  // ------------------------------------------------------------ helpers

  /**
   * A change sent to the backend. When it fails (refused, a row changed by someone else meanwhile, no internet), the tables
   * are read again from the copy on this computer before the error goes on: the screen then shows what was really kept.
   */
  private async run<T>(work: () => Promise<T>): Promise<T> {
    this.saving.update((n) => n + 1);
    try {
      const result = await work();
      this.version.update((n) => n + 1);
      return result;
    } catch (error) {
      await this.refreshFromCopy();
      throw error;
    } finally {
      this.saving.update((n) => n - 1);
    }
  }

  /** The saves still on their way, per table: the next one waits for them. */
  private readonly sendQueue = new Map<number, Promise<unknown>>();
  /** Versions this window's own saves moved rows on: row id → (version before → version after). */
  private readonly ownSaves = new Map<number, Map<number, number>>();

  private oneAtATime<T>(sheetId: number, work: () => Promise<T>): Promise<T> {
    const next = (this.sendQueue.get(sheetId) ?? Promise.resolve()).catch(() => undefined).then(work);
    this.sendQueue.set(sheetId, next);
    next
      .finally(() => {
        if (this.sendQueue.get(sheetId) === next) this.sendQueue.delete(sheetId);
      })
      .catch(() => undefined);
    return next;
  }

  /** The version an edit made on `shown` should be sent with: moved on by this window's own saves of that row since, and
   * by nothing else (a change by someone else stays a conflict). */
  private afterOwnSaves(rowId: number, shown: number | undefined): number | undefined {
    const steps = this.ownSaves.get(rowId);
    let version = shown;
    for (let hops = 0; version !== undefined && steps?.has(version) && hops < 1000; hops++) version = steps.get(version);
    return version;
  }

  private patchSheets(update: (sheets: SheetWithRows[]) => SheetWithRows[]) {
    this.workbook.update((book) => (book ? { ...book, sheets: update(book.sheets) } : book));
  }

  private patchSheet(sheetId: number, update: (sheet: SheetWithRows) => SheetWithRows) {
    this.patchSheets((sheets) => sheets.map((sheet) => (sheet.sheetId === sheetId ? update(sheet) : sheet)));
  }

  private withMeta(sheet: SheetWithRows, meta: Sheet): SheetWithRows {
    return { ...sheet, ...meta, rows: sheet.rows, rowCount: sheet.rows.length };
  }

  // ------------------------------------------------------------- tables

  async createSheet(input: { title: string; heading?: string; about?: string; columns?: Column[]; rows?: Cells[] }) {
    const mac = this.mac();
    if (!mac) throw new Error('No MAC is open');
    const sheet = await this.run(() => this.api.createSheet(mac.macId, input));
    this.patchSheets((sheets) => [...sheets, sheet]);
    return sheet;
  }

  async updateSheet(sheetId: number, input: { title: string; heading?: string; about?: string }) {
    const before = this.sheet(sheetId);
    const meta = await this.run(() => this.api.updateSheet(sheetId, input));
    this.patchSheet(sheetId, (sheet) => this.withMeta(sheet, meta));
    // A rename rewrites other tables' formulas and links: read them again.
    if (before && before.title !== meta.title) await this.reload();
    return meta;
  }

  async saveColumns(sheetId: number, columns: Column[]) {
    const before = this.sheet(sheetId);
    const meta = await this.run(() => this.api.saveColumns(sheetId, columns));
    const removed = (before?.columns ?? []).filter((old) => !meta.columns.some((column) => column.key === old.key));
    const renamed = (before?.columns ?? []).some((old) =>
      meta.columns.some((column) => column.key === old.key && column.name !== old.name),
    );
    if (renamed) {
      await this.reload();
    } else {
      this.patchSheet(sheetId, (sheet) => {
        const rows = removed.length
          ? sheet.rows.map((row) => {
              const data = { ...row.data };
              for (const column of removed) delete data[column.key];
              return { ...row, data };
            })
          : sheet.rows;
        return { ...this.withMeta(sheet, meta), rows };
      });
    }
    return meta;
  }

  async saveDashboard(sheetId: number, dashboard: Dashboard | null) {
    const meta = await this.run(() => this.api.saveDashboard(sheetId, dashboard));
    this.patchSheet(sheetId, (sheet) => this.withMeta(sheet, meta));
    return meta;
  }

  async deleteSheet(sheetId: number) {
    await this.run(() => this.api.deleteSheet(sheetId));
    this.patchSheets((sheets) => sheets.filter((sheet) => sheet.sheetId !== sheetId));
  }

  async reorderSheets(sheetIds: number[]) {
    const mac = this.mac();
    if (!mac) return;
    this.patchSheets((sheets) =>
      sheetIds
        .map((id, order) => {
          const sheet = sheets.find((item) => item.sheetId === id);
          return sheet ? { ...sheet, displayOrder: order } : null;
        })
        .filter((sheet): sheet is SheetWithRows => sheet !== null),
    );
    await this.run(() => this.api.reorderSheets(mac.macId, sheetIds));
  }

  // --------------------------------------------------------------- rows

  /** A new row's stand-in id (below 0) until it's saved. */
  private nextTempId = -1;
  /** Edits and deletes made to a row before it was saved, sent once it is. */
  private readonly heldEdits = new Map<number, CellChange[]>();
  private readonly heldDeletes = new Set<number>();

  async addRows(
    sheetId: number,
    rows: Cells[],
    options: { afterRowId?: number | null; import?: { fileName: string; mode: 'append' | 'replace' } } = {},
  ): Promise<Row[]> {
    if (options.import || (options.afterRowId !== undefined && options.afterRowId !== null)) {
      const added = await this.run(() => this.api.addRows(sheetId, rows, options));
      this.patchSheet(sheetId, (sheet) => {
        const kept = options.import?.mode === 'replace' ? [] : sheet.rows;
        const all = [...kept, ...added].sort((a, b) => a.position - b.position || a.rowId - b.rowId);
        return { ...sheet, rows: all, rowCount: all.length };
      });
      return added;
    }
    // Rows added at the end show at once (as a sheet's do), so what's typed
    // next lands in them; they get their real ids when saved.
    const sheet = this.sheet(sheetId);
    if (!sheet) return [];
    const last = sheet.rows.reduce((max, row) => Math.max(max, row.position), 0);
    const temps: Row[] = rows.map((data, index) => ({
      rowId: this.nextTempId--,
      sheetId,
      position: last + index + 1,
      data: Object.fromEntries(Object.entries(data).filter(([, value]) => value.trim())),
      importId: null,
      createdAt: '',
      updatedAt: '',
      version: 0,
      createdBy: null,
      updatedBy: null,
    }));
    this.patchSheet(sheetId, (current) => {
      const all = [...current.rows, ...temps];
      return { ...current, rows: all, rowCount: all.length };
    });
    try {
      const saved = await this.run(() => this.api.addRows(sheetId, rows));
      const real = new Map(temps.map((temp, index) => [temp.rowId, saved[index]]));
      // The real ids in, with the server's version and who added them; what was typed meanwhile stays (and is sent below).
      this.patchSheet(sheetId, (current) => {
        const rows = current.rows.map((row) => {
          const savedRow = real.get(row.rowId);
          return savedRow ? { ...savedRow, data: row.data } : row;
        });
        // Read again from the copy meanwhile (another change refused, a pull): a saved row it didn't have yet is put back.
        const shown = new Set(rows.map((row) => row.rowId));
        const missing = saved.filter((row) => !shown.has(row.rowId));
        const all = missing.length ? [...rows, ...missing].sort((a, b) => a.position - b.position || a.rowId - b.rowId) : rows;
        return { ...current, rows: all, rowCount: all.length };
      });
      const edits: CellChange[] = [];
      const deletes: number[] = [];
      for (const temp of temps) {
        const id = real.get(temp.rowId)!.rowId;
        for (const edit of this.heldEdits.get(temp.rowId) ?? []) edits.push({ ...edit, rowId: id });
        if (this.heldDeletes.has(temp.rowId)) deletes.push(id);
        this.heldEdits.delete(temp.rowId);
        this.heldDeletes.delete(temp.rowId);
      }
      if (edits.length) await this.updateCells(sheetId, edits);
      if (deletes.length) await this.deleteRows(sheetId, deletes);
      return saved;
    } catch (error) {
      const gone = new Set(temps.map((temp) => temp.rowId));
      for (const id of gone) {
        this.heldEdits.delete(id);
        this.heldDeletes.delete(id);
      }
      this.patchSheet(sheetId, (current) => {
        const kept = current.rows.filter((row) => !gone.has(row.rowId));
        return { ...current, rows: kept, rowCount: kept.length };
      });
      throw error;
    }
  }

  /**
   * Cell edits: shown at once, saved behind, each saved row as the backend gives it back (its version, who changed it). If
   * saving fails, the table is read again from the copy on this computer and the toast says why. Returns whether it was saved.
   */
  async updateCells(sheetId: number, changes: CellChange[]): Promise<boolean> {
    if (!changes.length) return true;
    const sheet = this.sheet(sheetId);
    if (!sheet) return false;
    const byRow = new Map<number, CellChange[]>();
    for (const change of changes) byRow.set(change.rowId, [...(byRow.get(change.rowId) ?? []), change]);
    this.patchSheet(sheetId, (current) => ({
      ...current,
      rows: current.rows.map((row) => {
        const edits = byRow.get(row.rowId);
        if (!edits) return row;
        const data = { ...row.data };
        for (const edit of edits) {
          const value = (edit.value ?? '').trim();
          if (value) data[edit.key] = value;
          else delete data[edit.key];
        }
        return { ...row, data };
      }),
    }));
    // A row still being saved: its edits wait for its real id.
    const held = changes.filter((change) => change.rowId < 0);
    for (const change of held) this.heldEdits.set(change.rowId, [...(this.heldEdits.get(change.rowId) ?? []), change]);
    // Each edit carries the version of the row it was made on, so the server can tell when someone else changed the row since.
    const shown = new Map(sheet.rows.map((row) => [row.rowId, row.version]));
    const sending = changes.filter((change) => change.rowId > 0).map((change) => ({ ...change, version: shown.get(change.rowId) }));
    if (!sending.length) return true;
    try {
      // One save at a time per table: an edit sent while an earlier one of this window is still on its way would
      // otherwise carry the version from before it, and be refused as if someone else had changed the row.
      const saved = await this.oneAtATime(sheetId, async () => {
        const sent = sending.map((change) => ({ ...change, version: this.afterOwnSaves(change.rowId, change.version) }));
        const rows = await this.run(() => this.api.updateCells(sheetId, sent));
        for (const row of rows) {
          const from = sent.find((change) => change.rowId === row.rowId)?.version;
          if (from !== undefined && row.version !== from) {
            const steps = this.ownSaves.get(row.rowId) ?? new Map<number, number>();
            steps.set(from, row.version);
            this.ownSaves.set(row.rowId, steps);
          }
        }
        return rows;
      });
      const byId = new Map(saved.map((row) => [row.rowId, row]));
      this.patchSheet(sheetId, (current) => ({
        ...current,
        rows: current.rows.map((row) => byId.get(row.rowId) ?? row),
      }));
      return true;
    } catch (error) {
      // Read again from the copy already (run): not put back as it was shown before.
      this.toasts.error(`Not saved: ${errorText(error)}`);
      return false;
    }
  }

  /** Rows deleted once the backend has deleted them. If it refuses, the table is read again from the copy and the error goes on. */
  async deleteRows(sheetId: number, rowIds: number[]) {
    if (!rowIds.length) return;
    for (const id of rowIds) if (id < 0) this.heldDeletes.add(id);
    const saved = rowIds.filter((id) => id > 0);
    if (saved.length) await this.run(() => this.api.deleteRows(sheetId, saved));
    const gone = new Set(rowIds);
    this.patchSheet(sheetId, (sheet) => {
      const rows = sheet.rows.filter((row) => !gone.has(row.rowId));
      return { ...sheet, rows, rowCount: rows.length };
    });
  }

  /** The rows in the order given (sorted or moved in the sheet): shown so at once, saved behind (read again from the copy if refused). */
  async reorderRows(sheetId: number, rowIds: number[]) {
    const sheet = this.sheet(sheetId);
    if (!sheet) return;
    const at = new Map(rowIds.map((id, index) => [id, index]));
    const named = sheet.rows.filter((row) => at.has(row.rowId)).sort((a, b) => at.get(a.rowId)! - at.get(b.rowId)!);
    const rest = sheet.rows.filter((row) => !at.has(row.rowId));
    const rows = [...named, ...rest].map((row, index) => ({ ...row, position: index + 1 }));
    this.patchSheet(sheetId, (current) => ({ ...current, rows }));
    const saved = rowIds.filter((id) => id > 0);
    if (saved.length) await this.run(() => this.api.reorderRows(sheetId, saved));
  }

  async undoImport(sheetId: number, importId: number) {
    const removed = await this.run(() => this.api.undoImport(importId));
    this.patchSheet(sheetId, (sheet) => {
      const rows = sheet.rows.filter((row) => row.importId !== importId);
      return { ...sheet, rows, rowCount: rows.length };
    });
    return removed;
  }
}
