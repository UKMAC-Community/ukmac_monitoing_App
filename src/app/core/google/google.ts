import { computed, inject, Injectable, signal } from '@angular/core';

import { WorkbookFormulas } from '@shared/formula/sheet-formulas';
import type { FileLayout } from '@shared/excel/file-layout';
import { readExcelSheets, tableFromSheet, type ExcelSheetData } from '@shared/excel/sheet-from-excel';
import { movedTab } from './connect-plan';
import { cellsFor, headerMapOf, matchHeaders, newColumns } from './sheet-sync';
import { parseLinkSource, plotColumnKey, todayIso } from '@shared/sheet/columns';
import { Api, errorText } from '../api';
import { MacList } from '../mac-list';
import type { DriveFile, GoogleLink, GoogleStatus, SheetWithRows, Workbook } from '../models';
import { PowerBi } from '../powerbi';
import { Toasts } from '../toast';
import { WorkbookStore } from '../workbook-store';

/** What a read of a Google Sheet's tab into its table did. */
/** One Google Sheet downloaded for several tables, and its tabs as each way of reading them found them (a tab's own layout, or plain). */
interface SharedDownload {
  bytes: Promise<ArrayBuffer>;
  opened: Map<string, Promise<ExcelSheetData[]>>;
}

export interface SyncOutcome {
  rows: number;
  /** Names of the columns that were added because the tab had new headers. */
  added: string[];
  /** Cells that don't fit their column (drawn red in the table). */
  problems: number;
  /** Rows of the tab left out because they have no zone plot (a Zone Measurement row without one). */
  skipped?: number;
  /** The tab has more rows than the app takes. */
  truncated: boolean;
}

/** A Google Sheet opened: its file and the tabs that have data. */
export interface OpenedSheet {
  file: DriveFile;
  bytes: ArrayBuffer;
  tabs: ExcelSheetData[];
}

/**
 * Google sign-in and Google Sheets: who is signed in, which tables are kept in step with a tab, and
 * reading a tab into its table. Everything with Google happens in the backend (src-tauri/src/google.rs),
 * which holds the tokens; this side only asks.
 */
@Injectable({ providedIn: 'root' })
export class Google {
  private readonly api = inject(Api);
  private readonly store = inject(WorkbookStore);
  private readonly toasts = inject(Toasts);
  private readonly macList = inject(MacList);
  private readonly powerBi = inject(PowerBi);

  readonly status = signal<GoogleStatus | null>(null);
  /** The browser is open on Google, waiting for the answer. */
  readonly signingIn = signal(false);
  /** Every table kept in step with a tab, of every MAC. */
  readonly links = signal<GoogleLink[]>([]);
  /** Bumped by the top bar's pencil: the open table page then shows its Google Sheet link. */
  readonly editLinkRequest = signal(0);
  /** Bumped by the top bar's Columns button: the open table page then shows how the Google Sheet's columns fill its own. */
  readonly connectionsRequest = signal(0);
  /** The Google Sheet is being read to show how its columns fill a table's (the top bar's Columns button shows it working). */
  readonly connectionsBusy = signal(false);
  /** The Zone Map's Columns button: the Zones table (its sheet id) opens on how the Google Sheet's columns fill its own, as soon as its page is up. */
  readonly pendingConnections = signal<number | null>(null);
  /** Tables being read now (by sheet id). */
  readonly syncing = signal<ReadonlySet<number>>(new Set());
  /** Tables whose last read failed (by sheet id), with why: kept until a read of it works, for the notifications. */
  readonly failures = signal<ReadonlyMap<number, string>>(new Map());
  /**
   * Google couldn't be reached at the last try (no internet). The tables keep showing what was last read, which is saved on
   * this computer; the next call that reaches Google ends it. Set by what Google calls do, not the browser's online flag.
   */
  readonly offline = signal(false);

  readonly signedIn = computed(() => this.status()?.signedIn ?? false);
  private started = false;

  async init() {
    if (this.started) return;
    this.started = true;
    await Promise.all([this.refreshStatus(), this.refreshLinks()]);
  }

  async refreshStatus() {
    try {
      this.status.set(await this.api.googleStatus());
    } catch {
      /* shown as not set up */
    }
  }

  async refreshLinks() {
    try {
      this.links.set(await this.api.listGoogleLinks());
    } catch {
      /* none shown */
    }
  }

  linkOf(sheetId: number) {
    return this.links().find((link) => link.sheetId === sheetId) ?? null;
  }

  isSyncing(sheetId: number) {
    return this.syncing().has(sheetId);
  }

  /**
   * MACs nobody has yet (made before accounts existed) go to the account that signs in, but one linked to Google Sheets
   * only if that account can open every one of them; a MAC nobody else could be checked for is taken by the first account.
   */
  async claimUnowned(): Promise<void> {
    try {
      const claimed: number[] = [];
      for (const mac of await this.api.unownedMacs()) {
        let open = true;
        for (const id of mac.spreadsheetIds) {
          try {
            await this.api.googleFileInfo(id);
          } catch {
            open = false;
            break;
          }
        }
        if (open) claimed.push(mac.macId);
      }
      if (claimed.length && (await this.api.claimMacs(claimed)) > 0) {
        await this.macList.refresh();
        await this.refreshLinks();
      }
    } catch {
      /* nothing to take, or Google can't be reached: they stay unowned and are tried at the next sign-in */
    }
  }

  async saveClient(clientId: string, clientSecret: string) {
    this.status.set(await this.api.googleSaveClient(clientId, clientSecret));
  }

  /** Opens Google in the browser; resolves when the user has finished there (or it failed). */
  async signIn(): Promise<boolean> {
    if (this.signingIn()) return false;
    this.signingIn.set(true);
    try {
      this.status.set(await this.api.googleSignIn());
      const who = this.status()?.email;
      this.toasts.show(who ? `Signed in as ${who}` : 'Signed in with Google');
      return true;
    } catch (error) {
      const text = errorText(error);
      if (text !== 'Sign-in cancelled.') this.toasts.error(text);
      return false;
    } finally {
      this.signingIn.set(false);
    }
  }

  async cancelSignIn() {
    try {
      await this.api.googleCancelSignIn();
    } catch {
      /* nothing was waiting */
    }
  }

  /**
   * Log out: Google is told to forget this app's access and the tokens are dropped. The Client ID
   * and secret stay, unless `forgetClient` is set: then they are removed too.
   */
  async signOut(forgetClient = false): Promise<boolean> {
    const wasSignedIn = this.signedIn();
    try {
      this.status.set(await this.api.googleSignOut(forgetClient));
      this.toasts.show(
        !forgetClient
          ? 'Logged out of Google. Sign in again to sync.'
          : wasSignedIn
            ? 'Logged out, and the Google client was forgotten.'
            : 'The Google client was forgotten.',
      );
      return true;
    } catch (error) {
      this.toasts.error(errorText(error));
      return false;
    }
  }

  /** A Google call that may find the sign-in has ended: the status is read again then, so the screen says so. */
  /** Runs a read of a table, remembering whether it failed (and why). */
  private async track<T>(sheetId: number, work: () => Promise<T>): Promise<T> {
    try {
      const done = await work();
      if (this.failures().has(sheetId)) this.failures.update((map) => new Map([...map].filter(([id]) => id !== sheetId)));
      return done;
    } catch (error) {
      this.failures.update((map) => new Map(map).set(sheetId, errorText(error)));
      throw error;
    }
  }

  private async guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      const done = await work();
      this.reached();
      return done;
    } catch (error) {
      this.reached(error);
      void this.refreshStatus();
      throw error;
    }
  }

  /** Notes how a call to Google went: one that got an answer (even a no) ends `offline`, one that couldn't reach it starts it. */
  reached(error?: unknown) {
    this.offline.set(error !== undefined && isOffline(error));
  }

  listSheets(query: string) {
    return this.guard(() => this.api.googleListSpreadsheets(query.trim() || null));
  }

  /** A sheet (picked from the list, or pasted as a link) downloaded and its tabs read (`set`: one tab as the person said its names and data are). */
  async open(file: string, set?: { tab: string; layout: FileLayout }): Promise<OpenedSheet> {
    return this.guard(async () => {
      const info = await this.api.googleFileInfo(file);
      const bytes = await this.api.googleDownload(info.id);
      return { file: info, bytes, tabs: await readExcelSheets(bytes, set) };
    });
  }

  /**
   * Makes a table of a tab, linked to it, in the open MAC. The table's columns are the tab's headers
   * (their types guessed from what's under them), its rows the tab's rows.
   */
  async importTab(opened: OpenedSheet, data: ExcelSheetData, input: { title: string; heading: string }): Promise<SheetWithRows> {
    const { columns, rows } = tableFromSheet(data);
    const created = await this.store.createSheet({
      title: input.title,
      heading: input.heading,
      about: `Read from the Google Sheet “${opened.file.name}”, tab “${data.name}”. Press Sync to read it again.`,
      columns,
      rows,
    });
    try {
      const matched = new Map(created.columns.map((column, index) => [index, column] as const));
      await this.api.saveGoogleLink({
        sheetId: created.sheetId,
        spreadsheetId: opened.file.id,
        spreadsheetTitle: opened.file.name,
        tabTitle: data.name,
        headerMap: headerMapOf(data.headers, matched),
        rowCount: created.rows.length,
      });
      await this.refreshLinks();
    } catch (error) {
      // The table exists but isn't linked: say so rather than leave it looking synced.
      this.toasts.error(`“${input.title}” was made, but couldn't be linked to Google: ${errorText(error)}`);
    }
    void this.macList.refresh();
    this.powerBi.changed();
    return created;
  }

  /** Connects a table that already exists to a tab, with the column matches the user made. */
  async connectTable(
    sheetId: number,
    link: { spreadsheetId: string; spreadsheetTitle: string; tabTitle: string; headerMap: Record<string, string>; layout?: FileLayout | null },
    rowCount: number,
  ) {
    await this.api.saveGoogleLink({ sheetId, ...link, rowCount });
    await this.refreshLinks();
  }

  /**
   * Reads the table's tab again: the rows there are replaced by the tab's, columns the tab has
   * gained are added. (Edits made in the table to what comes from the tab are overwritten, which
   * is what keeping in step means.)
   */
  async sync(sheetId: number): Promise<SyncOutcome> {
    const link = this.linkOf(sheetId);
    if (!link) throw new Error("This table isn't linked to a Google Sheet.");
    if (this.isSyncing(sheetId)) throw new Error('This table is being read already.');
    this.syncing.update((set) => new Set(set).add(sheetId));
    try {
      return await this.track(sheetId, () => this.guard(() => this.read(link)));
    } finally {
      this.syncing.update((set) => {
        const next = new Set(set);
        next.delete(sheetId);
        return next;
      });
    }
  }

  private async read(linked: GoogleLink, shared?: SharedDownload): Promise<SyncOutcome> {
    let link = linked;
    const bytes = shared ? await shared.bytes : await this.api.googleDownload(link.spreadsheetId);
    // Where the tab's names and data are, if the person said when it was connected; else found as for any tab.
    const set = link.layout ? { tab: link.tabTitle, layout: link.layout } : undefined;
    // Opening the workbook is the slow part: tables read the same way from one download share the opening.
    const way = set ? `${set.tab.trim().toLowerCase()}\n${JSON.stringify(set.layout)}` : 'plain';
    let opening = shared?.opened.get(way);
    if (!opening) {
      opening = readExcelSheets(bytes, set);
      shared?.opened.set(way, opening);
    }
    const tabs = await opening;
    const same = (name: string) => name.trim().toLowerCase() === link.tabTitle.trim().toLowerCase();
    let data = tabs.find((tab) => tab.name === link.tabTitle) ?? tabs.find((tab) => same(tab.name));

    // The MAC's tables: the open ones are in memory, another MAC's are read.
    const open = this.store.mac()?.macId === link.macId;
    const book = open ? this.store.sheets() : (await this.api.getWorkbook(link.macId)).sheets;
    let sheet = book.find((item) => item.sheetId === link.sheetId);
    if (!sheet) throw new Error("The table doesn't exist any more.");

    if (!data) {
      // The tab is gone. When the sheet has one tab the table goes by now (the farm's Fungicide tab became its Pesticide tab), the
      // link follows it, its matches kept (a layout set for the old tab is not the new one's); else the person is told.
      const moved = movedTab(sheet, tabs, link.tabTitle);
      if (!moved) {
        throw new Error(`The tab “${link.tabTitle}” isn't in the Google Sheet any more. Its tabs: ${tabs.map((tab) => tab.name).join(', ')}.`);
      }
      link = await this.api.saveGoogleLink({
        sheetId: link.sheetId,
        spreadsheetId: link.spreadsheetId,
        spreadsheetTitle: link.spreadsheetTitle,
        tabTitle: moved.name,
        headerMap: link.headerMap,
        layout: null,
      });
      this.links.update((links) => links.map((item) => (item.sheetId === link.sheetId ? link : item)));
      data = moved;
    }

    let { matched, fresh } = matchHeaders(sheet.columns, data.headers, link.headerMap);
    const added = fresh.map((index) => data.headers[index]);
    if (!data.rows.length && sheet.rows.length) {
      throw new Error(`The tab “${data.name}” has no rows right now, so the table was left as it is.`);
    }
    if (fresh.length) {
      const meta = await this.api.saveColumns(sheet.sheetId, [...sheet.columns, ...newColumns(data, fresh)]);
      sheet = { ...sheet, columns: meta.columns };
      ({ matched, fresh } = matchHeaders(sheet.columns, data.headers, link.headerMap));
    }

    const formulas = new WorkbookFormulas(book, todayIso());
    const { rows, problems, skipped } = cellsFor(
      matched,
      data,
      (column) => (column.type === 'link' ? formulas.linkOptions(parseLinkSource(column.source)) : []),
      // Only when the tab has the zone plot's column: a tab without it keeps every row.
      [...matched.values()].some((column) => column.key === plotColumnKey(sheet)) ? plotColumnKey(sheet) : null,
    );
    await this.api.addRows(sheet.sheetId, rows, {
      import: { fileName: `Google Sheets · ${link.spreadsheetTitle} › ${link.tabTitle}`, mode: 'replace' },
    });
    const updated = await this.api.googleLinkSynced(sheet.sheetId, rows.length, headerMapOf(data.headers, matched, link.headerMap));
    this.links.update((links) => links.map((item) => (item.sheetId === updated.sheetId ? updated : item)));
    if (open) await this.store.reload();
    void this.macList.refresh();
    this.powerBi.changed();
    return { rows: rows.length, added, problems, skipped, truncated: !!data.truncated };
  }

  /**
   * Reads several tables, each Google Sheet downloaded and opened once however many of its tabs are wanted (a MAC whose tables
   * all sit in one sheet is one download, not one per table). A table that can't be read doesn't stop the others.
   */
  async syncMany(sheetIds: number[], onProgress?: (done: number, total: number) => void): Promise<Map<number, SyncOutcome | Error>> {
    const results = new Map<number, SyncOutcome | Error>();
    const downloads = new Map<string, SharedDownload>();
    for (const sheetId of sheetIds) {
      const link = this.linkOf(sheetId);
      if (!link) {
        results.set(sheetId, new Error("This table isn't linked to a Google Sheet."));
        continue;
      }
      if (this.isSyncing(sheetId)) {
        results.set(sheetId, new Error('This table is being read already.'));
        continue;
      }
      this.syncing.update((set) => new Set(set).add(sheetId));
      try {
        let shared = downloads.get(link.spreadsheetId);
        if (!shared) {
          shared = { bytes: this.api.googleDownload(link.spreadsheetId), opened: new Map() };
          downloads.set(link.spreadsheetId, shared);
        }
        const download = shared;
        results.set(sheetId, await this.track(sheetId, () => this.guard(async () => this.read(link, download))));
      } catch (error) {
        results.set(sheetId, error instanceof Error ? error : new Error(errorText(error)));
      } finally {
        this.syncing.update((set) => {
          const next = new Set(set);
          next.delete(sheetId);
          return next;
        });
        onProgress?.(results.size, sheetIds.length);
      }
    }
    return results;
  }

  /** The MAC's tables that a Google Sheet for input is made for: the ones not already linked (Zones too, the file carries no data). */
  inputTables(book: Workbook): SheetWithRows[] {
    return book.sheets.filter((sheet) => !this.linkOf(sheet.sheetId));
  }

  /** `sync`, with its result told to the user. */
  async syncAndTell(sheetId: number): Promise<boolean> {
    try {
      const outcome = await this.sync(sheetId);
      const parts = [`${outcome.rows} row${outcome.rows === 1 ? '' : 's'} read from Google`];
      if (outcome.added.length) parts.push(`new column${outcome.added.length === 1 ? '' : 's'}: ${outcome.added.join(', ')}`);
      if (outcome.problems) parts.push(`${outcome.problems} cell${outcome.problems === 1 ? '' : 's'} to check (drawn red)`);
      this.toasts.show(parts.join(' · '), outcome.problems ? 'info' : 'ok');
      if (outcome.truncated) this.toasts.show('The Google tab has more rows than the app takes at a time (5000): the first 5000 were read.', 'info');
      return true;
    } catch (error) {
      if (isOffline(error)) this.toasts.show(OFFLINE_NOTE, 'info');
      else this.toasts.error(errorText(error));
      return false;
    }
  }

  /**
   * Points a table's link at another Google Sheet or tab. The column matches the link remembers stay,
   * so the same headers fill the same columns. Nothing is read until Sync. Returns false when the
   * link is already this sheet and tab (nothing to change).
   */
  async relink(sheetId: number, target: { spreadsheetId: string; spreadsheetTitle: string; tabTitle: string }): Promise<boolean> {
    const link = this.linkOf(sheetId);
    if (!link) throw new Error("This table isn't linked to a Google Sheet.");
    if (link.spreadsheetId === target.spreadsheetId && link.tabTitle === target.tabTitle) return false;
    const saved = await this.api.saveGoogleLink({ sheetId, ...target, headerMap: link.headerMap, layout: link.layout });
    this.links.update((links) => links.map((item) => (item.sheetId === saved.sheetId ? saved : item)));
    return true;
  }

  async disconnect(sheetId: number) {
    await this.api.deleteGoogleLink(sheetId);
    this.links.update((links) => links.filter((link) => link.sheetId !== sheetId));
    // Disconnected on purpose: the app doesn't link it again by itself (AutoSync.linkNewTables).
    await this.api.setSetting(noAutoLink(sheetId), 'off').catch(() => undefined);
  }

  /** "2 min ago", from the backend's UTC time. */
  ago(utc: string | null): string {
    if (!utc) return 'not read yet';
    const then = new Date(`${utc.replace(' ', 'T')}Z`).getTime();
    if (!Number.isFinite(then)) return utc;
    const minutes = Math.max(0, Math.round((Date.now() - then) / 60_000));
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} h ago`;
    return new Date(then).toLocaleDateString('en-GB', { timeZone: 'Asia/Phnom_Penh' });
  }
}

/** What the backend says when Google couldn't be reached at all (src-tauri/src/services/google.rs `net`): no internet, not a no. */
const NO_NETWORK = [/can.t reach google/i, /didn.t answer in time/i, /couldn.t talk to google/i];

/** Whether an error (or its text) means Google couldn't be reached (no internet), rather than that it refused or the tab is wrong. */
export function isOffline(error: unknown): boolean {
  if (error === null || error === undefined) return false;
  const text = errorText(error);
  return NO_NETWORK.some((words) => words.test(text));
}

/** Told when a read finds no internet: nothing is lost, the tables keep what was last read. */
export const OFFLINE_NOTE = 'No internet: the tables keep what was last read from Google, saved on this computer.';

/** The setting that keeps a table the person disconnected from being linked again by the app itself. */
export function noAutoLink(sheetId: number) {
  return `sheet.${sheetId}.autoLink`;
}

/** A Google Sheet's address, as the browser shows it (pasted back, it opens the same sheet). */
export function sheetUrl(spreadsheetId: string) {
  return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
}

/** A tab's name as a table name (a table's name can't have [ or ] in it). */
export function tableNameOf(tab: string) {
  return tab.replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
}
