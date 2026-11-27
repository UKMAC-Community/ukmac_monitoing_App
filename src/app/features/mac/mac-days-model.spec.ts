import type { Column } from '@core/models';
import { makeSheet } from '@shared/testing/test-helpers';
import { addDays, addMonths, dayIndex, dayTables, monthDays, monthStats, monthTables, nearestDays, shortTitle, toneOf } from './mac-days-model';

const col = (key: string, name: string, extra: Partial<Column> = {}): Column => ({ key, name, type: 'text', ...extra });
const date = (key: string, name: string, extra: Partial<Column> = {}) => col(key, name, { type: 'date', ...extra });

describe('the MAC dashboard day strip', () => {
  const zone = col('c1', 'Zone plot', { type: 'link', source: "'Zones'[Plot]", required: true });
  const progress = makeSheet(4, 'Plant Progress', [col('c0', 'ID', { type: 'number' }), zone, date('c2', 'Record date'), date('c3', 'Replant date')], [
    { c0: '1', c1: 'A10', c2: '2026-11-09', c3: '2026-11-09' },
    { c0: '2', c1: 'A2', c2: '2026-11-09' },
    { c0: '3', c1: 'A3', c2: '2026-11-02', c3: 'not a date' },
  ]);
  const harvest = makeSheet(10, 'Harvest', [zone, date('c2', 'Date harvest'), col('c3', 'Harvest yield', { type: 'number', unit: 'kg' })], [
    { c1: 'A1', c2: '2026-11-09', c3: '117.9' },
    { c1: 'A1', c2: '2026-11-09', c3: '28' },
    { c1: 'A2', c2: '2026-11-10', c3: '1,000' },
  ]);
  const zones = makeSheet(1, 'Zones', [col('c1', 'Plot')], [{ c1: 'A1' }]);
  const sheets = [zones, progress, harvest];

  it('finds every day the tables date something, counting a record dated twice on a day once', () => {
    const index = dayIndex(sheets);
    expect(index.days).toEqual(['2026-11-02', '2026-11-09', '2026-11-10']);
    expect(index.summary.get('2026-11-09')).toEqual({ records: 4, tables: 2 });
    expect(index.byTable.get('2026-11-09')).toEqual([
      { sheetId: 4, title: 'Plant Progress', kind: 'Plant Progress', records: 2 },
      { sheetId: 10, title: 'Harvest', kind: 'Harvest', records: 2 },
    ]);
  });

  it('says, for a day, each table with its date columns and plots (each once, in order) and what the harvest weighed', () => {
    const tables = dayTables(sheets, dayIndex(sheets), '2026-11-09');
    expect(tables.map((table) => [table.title, table.count])).toEqual([
      ['Plant Progress', 2],
      ['Harvest', 2],
    ]);
    expect(tables[0].columns).toEqual([
      { key: 'c2', name: 'Record date', stage: '', count: 2, names: ['A2', 'A10'] },
      { key: 'c3', name: 'Replant date', stage: '', count: 1, names: ['A10'] },
    ]);
    expect(tables[1].columns[0].names).toEqual(['A1']);
    expect(tables[1].total).toBe('145.9 kg');
    expect(tables[0].total).toBe('');
  });

  it('gives a date column its stage in short where its name does not say it, which tells two of one name apart', () => {
    const qa = makeSheet(11, 'QA/QC', [
      col('c1', 'Zone', { type: 'link', source: "'Zones'[Plot]" }),
      date('c2', '1st Date', { box: '8 · Harvest (75–150 DAT)' }),
      date('c3', '1st Date', { box: '10 · End of Cycles' }),
      date('c4', '75–150 DAT Harvest', { box: '8 · Harvest (75–150 DAT)' }),
      date('c5', 'W1 Date', { box: '9 · Plant Health', group: 'Pest 0–70' }),
      date('c6', 'W1 Date', { box: '9 · Plant Health', group: 'Pest 0–150' }),
    ], [{ c1: 'B4', c2: '2026-08-22', c3: '2026-08-22', c4: '2026-08-22', c5: '2026-08-22', c6: '2026-08-22' }]);
    const [table] = dayTables([qa], dayIndex([qa]), '2026-08-22');
    expect(table.columns.map((column) => [column.name, column.stage])).toEqual([
      ['1st Date', 'Harvest'],
      ['1st Date', 'End of Cycles'],
      ['75–150 DAT Harvest', ''],
      ['W1 Date', 'Plant Health · Pest 0–70'],
      ['W1 Date', 'Plant Health · Pest 0–150'],
    ]);
    expect(table.count).toBe(1);
  });

  it('lists the tables a month dates something in, in the tables\' order, with their records that month', () => {
    const index = dayIndex(sheets);
    expect(monthTables(sheets, index, '2026-11')).toEqual([
      { sheetId: 4, title: 'Plant Progress', kind: 'Plant Progress', total: 3 },
      { sheetId: 10, title: 'Harvest', kind: 'Harvest', total: 3 },
    ]);
    expect(monthTables(sheets, index, '2026-10')).toEqual([]);
  });

  it('counts a month: its records, those dated ahead of today, the busiest day, and the month before over the same days', () => {
    const log = makeSheet(20, 'Log', [date('c1', 'Date')], [
      { c1: '2026-10-02' },
      { c1: '2026-10-25' },
      { c1: '2026-11-01' },
      { c1: '2026-11-03' },
      { c1: '2026-11-03' },
      { c1: '2026-11-28' },
    ]);
    const index = dayIndex([log]);
    const stats = monthStats(index, '2026-11', '2026-11-21');
    expect(stats).toMatchObject({ total: 4, ahead: 1, before: 1, busiest: { day: '2026-11-03', records: 2 }, activeDays: 3, days: 30 });
    // Up to the 21st: 3 this month against October's 1 (the 25th is after the 21st, so left out).
    expect(stats.change).toBe(2);
    // A month gone by is set against the whole month before.
    expect(monthStats(index, '2026-10', '2026-11-21')).toMatchObject({ total: 2, ahead: 0, before: 0, change: null });
  });

  it('gives each table one colour and a name short enough for a day', () => {
    expect(toneOf('harvest')).toBe(toneOf('harvest'));
    expect(toneOf('harvest')).not.toBe(toneOf('qa-qc-management'));
    expect(shortTitle('QA/QC Management')).toBe('QA/QC');
    expect(shortTitle('Harvest')).toBe('Harvest');
  });

  it('names a record by its batch when it has no plot', () => {
    const nursery = makeSheet(3, 'Nursery Progress', [col('c0', 'ID', { type: 'number' }), col('c1', 'Batch number', { type: 'link', source: "'Batch'[Batch number]" }), date('c2', 'Supply date')], [
      { c0: '1', c1: 'NB-2026-01', c2: '2026-06-06' },
    ]);
    expect(dayTables([nursery], dayIndex([nursery]), '2026-06-06')[0].columns[0].names).toEqual(['NB-2026-01']);
  });

  it('finds the nearest days with something before and after a quiet one', () => {
    const index = dayIndex(sheets);
    expect(nearestDays(index, '2026-11-05')).toEqual({ before: '2026-11-02', after: '2026-11-09' });
    expect(nearestDays(index, '2026-11-21')).toEqual({ before: '2026-11-10', after: null });
    expect(dayTables(sheets, index, '2026-11-21')).toEqual([]);
  });

  it('counts days and months across a year and lays a month out in whole weeks, Monday first', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    // November 2026 starts on a Sunday and ends on a Monday: Mon 26 Oct to Sun 6 Dec, six weeks.
    const november = monthDays('2026-11');
    expect([november[0], november.at(-1), november.length]).toEqual(['2026-10-26', '2026-12-06', 42]);
    // February 2027 is four whole weeks (Mon 1 to Sun 28).
    const february = monthDays('2027-02');
    expect([february[0], february.at(-1), february.length]).toEqual(['2027-02-01', '2027-02-28', 28]);
  });
});
