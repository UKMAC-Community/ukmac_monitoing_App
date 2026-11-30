import { TestBed } from '@angular/core/testing';

import { makeMac } from '@shared/testing/test-helpers';
import { Api } from './api';
import type { Column, Row, SheetWithRows, Workbook } from './models';
import { Toasts } from './toast';
import { WorkbookStore } from './workbook-store';

const COLUMNS: Column[] = [
  { key: 'c1', name: 'Zone', type: 'text' },
  { key: 'c2', name: 'Live plant', type: 'number' },
];

const row = (rowId: number, data: Record<string, string>, extra: Partial<Row> = {}): Row => ({
  rowId,
  sheetId: 10,
  position: rowId,
  data,
  importId: null,
  createdAt: '2026-11-30 01:00:00',
  updatedAt: '2026-11-30 01:00:00',
  version: 1,
  createdBy: 'staff@example.test',
  updatedBy: 'staff@example.test',
  ...extra,
});

const sheetOf = (rows: Row[]): SheetWithRows => ({
  sheetId: 10,
  macId: 1,
  title: 'Zone Records',
  heading: 'Planting',
  icon: null,
  about: '',
  templateKey: null,
  columns: COLUMNS,
  dashboard: null,
  displayOrder: 1,
  rowCount: rows.length,
  createdAt: '2026-11-30 01:00:00',
  updatedAt: '2026-11-30 01:00:00',
  rows,
});

const bookOf = (rows: Row[]): Workbook => ({ mac: makeMac({ myRole: 'farm_staff' }), sheets: [sheetOf(rows)] });

/** A promise resolved from outside. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => (resolve = yes));
  return { promise, resolve };
}

describe('WorkbookStore: what the server refuses is read again from the copy', () => {
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let errors: string[];
  let store: WorkbookStore;
  /** What the copy on this computer holds (the backend brings it up to the server's on a conflict). */
  let copy: Workbook;

  beforeEach(() => {
    errors = [];
    copy = bookOf([row(1, { c1: 'A1', c2: '18' }), row(2, { c1: 'A2', c2: '20' })]);
    api = {
      getWorkbook: vi.fn(async () => structuredClone(copy)),
      updateCells: vi.fn(),
      addRows: vi.fn(),
      deleteRows: vi.fn(),
      reorderRows: vi.fn(),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: Api, useValue: api },
        { provide: Toasts, useValue: { error: (text: string) => errors.push(text), show: vi.fn() } },
      ],
    });
    store = TestBed.inject(WorkbookStore);
    store.workbook.set(structuredClone(copy));
  });

  const rows = () => store.sheet(10)!.rows;

  it('a refused edit shows the copy (the server’s row), not the rows shown before, and the toast says why', async () => {
    // Someone else changed row 1 meanwhile: the backend put the server's row in the copy, then failed.
    copy = bookOf([row(1, { c1: 'A1', c2: '15' }, { version: 3, updatedBy: 'manager@example.test' }), row(2, { c1: 'A2', c2: '20' })]);
    api['updateCells'].mockRejectedValue('Someone else changed this row meanwhile: it now shows what they saved.');
    const saved = await store.updateCells(10, [{ rowId: 1, key: 'c2', value: '19' }]);
    expect(saved).toBe(false);
    expect(rows()[0].data['c2']).toBe('15');
    expect(rows()[0].version).toBe(3);
    expect(rows()[0].updatedBy).toBe('manager@example.test');
    expect(errors).toEqual(['Not saved: Someone else changed this row meanwhile: it now shows what they saved.']);
    expect(store.saving()).toBe(0);
  });

  it('an edit shows at once, then takes the row as the backend gives it back: its version and who changed it', async () => {
    const answer = deferred<Row[]>();
    api['updateCells'].mockReturnValue(answer.promise);
    const saving = store.updateCells(10, [{ rowId: 2, key: 'c2', value: '19' }]);
    expect(rows()[1].data['c2']).toBe('19');
    answer.resolve([row(2, { c1: 'A2', c2: '19' }, { version: 2, updatedBy: 'staff@example.test', updatedAt: '2026-11-30 02:00:00' })]);
    expect(await saving).toBe(true);
    expect(rows()[1].version).toBe(2);
    expect(rows()[1].updatedAt).toBe('2026-11-30 02:00:00');
    expect(api['getWorkbook']).not.toHaveBeenCalled();
  });

  it('a new row gets its id, version and who added it from the result, keeping what was typed meanwhile', async () => {
    const answer = deferred<Row[]>();
    api['addRows'].mockReturnValue(answer.promise);
    const adding = store.addRows(10, [{ c1: 'A3' }]);
    expect(rows()).toHaveLength(3);
    expect(rows()[2].rowId).toBeLessThan(0);
    expect(rows()[2].version).toBe(0);
    answer.resolve([row(30, { c1: 'A3' }, { position: 3, version: 1, createdBy: 'staff@example.test', updatedBy: 'staff@example.test' })]);
    await adding;
    expect(rows()[2]).toMatchObject({ rowId: 30, version: 1, createdBy: 'staff@example.test', data: { c1: 'A3' } });
  });

  it('a refused new row goes (the tables read again from the copy) and the error goes on to the screen that added it', async () => {
    api['addRows'].mockRejectedValue('Your role on this farm does not let you add rows to this table.');
    await expect(store.addRows(10, [{ c1: 'A3' }])).rejects.toBe('Your role on this farm does not let you add rows to this table.');
    expect(rows().map((item) => item.rowId)).toEqual([1, 2]);
    expect(api['getWorkbook']).toHaveBeenCalledTimes(1);
  });

  it('a saved new row stays even when the tables were read again from the copy before it was in there', async () => {
    const answer = deferred<Row[]>();
    api['addRows'].mockReturnValue(answer.promise);
    const adding = store.addRows(10, [{ c1: 'A3' }]);
    // A pull read the open farm again meanwhile: the copy didn't have the new row yet.
    copy = bookOf([row(1, { c1: 'A1', c2: '18' }), row(2, { c1: 'A2', c2: '21' }, { version: 2 })]);
    expect(await store.refreshFromCopy()).toBe(true);
    answer.resolve([row(30, { c1: 'A3' }, { position: 3 })]);
    await adding;
    expect(rows().map((item) => item.rowId)).toEqual([1, 2, 30]);
    expect(rows()[1].data['c2']).toBe('21');
  });

  it('a refused delete shows the copy again, and the error goes on', async () => {
    api['deleteRows'].mockRejectedValue("You can delete only the rows you added.");
    await expect(store.deleteRows(10, [1])).rejects.toBe('You can delete only the rows you added.');
    expect(rows().map((item) => item.rowId)).toEqual([1, 2]);
    expect(api['getWorkbook']).toHaveBeenCalledTimes(1);
  });

  it('a refused reorder puts the saved order back (it was shown at once)', async () => {
    api['reorderRows'].mockRejectedValue("Your role on this farm doesn't let you change the rows' order.");
    await expect(store.reorderRows(10, [2, 1])).rejects.toBeTruthy();
    expect(rows().map((item) => item.rowId)).toEqual([1, 2]);
  });

  it('reading the copy again keeps what is shown when the copy cannot be read, or nothing changed in it', async () => {
    const shown = store.workbook();
    expect(await store.refreshFromCopy()).toBe(false);
    expect(store.workbook()).toBe(shown);
    api['getWorkbook'].mockRejectedValue('The copy could not be read.');
    expect(await store.refreshFromCopy()).toBe(false);
    expect(store.workbook()).toBe(shown);
  });
});

describe('WorkbookStore: each edit carries the version of the row it was made on', () => {
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let store: WorkbookStore;
  let copy: Workbook;

  beforeEach(() => {
    copy = bookOf([row(1, { c1: 'A1', c2: '18' }, { version: 3 }), row(2, { c1: 'A2', c2: '20' }, { version: 7 })]);
    api = { getWorkbook: vi.fn(async () => structuredClone(copy)), updateCells: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        { provide: Api, useValue: api },
        { provide: Toasts, useValue: { error: vi.fn(), show: vi.fn() } },
      ],
    });
    store = TestBed.inject(WorkbookStore);
    store.workbook.set(structuredClone(copy));
  });

  it('sends the version shown', async () => {
    api['updateCells'].mockImplementation(async (_sheet: number, changes: { rowId: number }[]) =>
      changes.map((change) => row(change.rowId, { c1: 'B1', c2: '18' }, { version: 4 })),
    );
    await store.updateCells(10, [{ rowId: 1, key: 'c1', value: 'B1' }]);
    expect(api['updateCells']).toHaveBeenCalledWith(10, [{ rowId: 1, key: 'c1', value: 'B1', version: 3 }]);
    expect(store.sheet(10)!.rows[0].version).toBe(4);
  });

  it('a second edit typed while the first is on its way waits for it and goes with the version it brought back', async () => {
    const first = deferred<Row[]>();
    api['updateCells'].mockImplementationOnce(() => first.promise);
    api['updateCells'].mockImplementationOnce(async () => [row(1, { c1: 'B1', c2: '19' }, { version: 5 })]);
    const one = store.updateCells(10, [{ rowId: 1, key: 'c1', value: 'B1' }]);
    const two = store.updateCells(10, [{ rowId: 1, key: 'c2', value: '19' }]);
    await new Promise((settled) => setTimeout(settled, 0));
    expect(api['updateCells']).toHaveBeenCalledTimes(1);
    first.resolve([row(1, { c1: 'B1', c2: '18' }, { version: 4 })]);
    expect(await one).toBe(true);
    expect(await two).toBe(true);
    expect(api['updateCells']).toHaveBeenLastCalledWith(10, [{ rowId: 1, key: 'c2', value: '19', version: 4 }]);
    expect(store.sheet(10)!.rows[0].version).toBe(5);
  });

  it('a change by someone else stays a conflict: the version shown is kept even after the copy was read again', async () => {
    const first = deferred<Row[]>();
    api['updateCells'].mockImplementationOnce(() => first.promise);
    api['updateCells'].mockImplementationOnce(async () => {
      throw new Error('Someone else changed this row.');
    });
    const one = store.updateCells(10, [{ rowId: 2, key: 'c1', value: 'Z' }]);
    const two = store.updateCells(10, [{ rowId: 1, key: 'c2', value: '30' }]);
    // The copy now holds someone else's newer row 1 (version 9), as the backend writes it on a conflict.
    copy = bookOf([row(1, { c1: 'A1', c2: '25' }, { version: 9 }), row(2, { c1: 'Z', c2: '20' }, { version: 8 })]);
    first.resolve([row(2, { c1: 'Z', c2: '20' }, { version: 8 })]);
    expect(await one).toBe(true);
    expect(await two).toBe(false);
    // Sent with 3, the version the edit was made on, not the 9 read since: the server refuses it.
    expect(api['updateCells']).toHaveBeenLastCalledWith(10, [{ rowId: 1, key: 'c2', value: '30', version: 3 }]);
  });
});
