import type { Column, SheetWithRows } from '@core/models';
import { displayCell, isIsoDate } from '@shared/sheet/columns';

/** One date column of a table, and the records it dates on the day. */
export interface DayColumn {
  key: string;
  name: string;
  /**
   * The stage it is in, short ("Harvest" for QA/QC's "8 · Harvest (75–150 DAT)"), when its name doesn't say it already: QA/QC's
   * "3rd Date" is told apart from End of Cycles' "3rd Date" by it. '' when there is none to say.
   */
  stage: string;
  /** How many records it dates that day. */
  count: number;
  /** Those records, each by its plot (or batch…), each once, in order. */
  names: string[];
}

/** A table with something dated on the day. */
export interface DayTable {
  sheetId: number;
  title: string;
  icon: string | null;
  /** Its records with anything dated that day (one dated twice that day counted once). */
  count: number;
  columns: DayColumn[];
  /** What the day's records add up to, where a table says it in kilograms (Harvest's yield): "1,234.5 kg"; else ''. */
  total: string;
}

/** Where a day is written: which table, which of its rows, which column. */
interface Hit {
  sheet: number;
  row: number;
  key: string;
}

/** A table's share of a day, as a calendar's day box says it: "Harvest 8". */
export interface DayCount {
  sheetId: number;
  title: string;
  /** What the table is (its template), for its colour; else its title. */
  kind: string;
  records: number;
}

export interface DayIndex {
  hits: ReadonlyMap<string, readonly Hit[]>;
  /** For each day with something on it: how many records, in how many tables. */
  summary: ReadonlyMap<string, { records: number; tables: number }>;
  /** For each day with something on it: each table with records that day, in the tables' order. */
  byTable: ReadonlyMap<string, readonly DayCount[]>;
  /** The days with something on them, in order. */
  days: readonly string[];
}

/**
 * Every day the MAC's tables date something, read once from their date columns (a sync replaces rows, so when a row was made says
 * when it was read, not when it was typed: only the dates written in the tables are used).
 */
export function dayIndex(sheets: readonly SheetWithRows[]): DayIndex {
  const hits = new Map<string, Hit[]>();
  sheets.forEach((sheet, at) => {
    const dates = sheet.columns.filter((column) => column.type === 'date');
    if (!dates.length) return;
    sheet.rows.forEach((row, index) => {
      for (const column of dates) {
        const raw = row.data[column.key];
        if (typeof raw !== 'string' || raw.length < 10) continue;
        const day = raw.slice(0, 10);
        if (!isIsoDate(day)) continue;
        let list = hits.get(day);
        if (!list) hits.set(day, (list = []));
        list.push({ sheet: at, row: index, key: column.key });
      }
    });
  });
  const summary = new Map<string, { records: number; tables: number }>();
  const byTable = new Map<string, DayCount[]>();
  for (const [day, list] of hits) {
    const rows = new Map<number, Set<number>>();
    for (const hit of list) {
      let set = rows.get(hit.sheet);
      if (!set) rows.set(hit.sheet, (set = new Set()));
      set.add(hit.row);
    }
    const counts = [...rows]
      .sort((a, b) => a[0] - b[0])
      .map(([at, set]): DayCount => ({ sheetId: sheets[at].sheetId, title: sheets[at].title, kind: sheets[at].templateKey ?? sheets[at].title, records: set.size }));
    byTable.set(day, counts);
    summary.set(day, { records: counts.reduce((sum, count) => sum + count.records, 0), tables: counts.length });
  }
  return { hits, summary, byTable, days: [...hits.keys()].sort() };
}

/** How many date columns a table lists for a day before "+ N more dates". */
export const DAY_COLUMNS = 6;

/** The tables with something dated on the day, in the tables' order, each with its date columns that day (in the table's order). */
export function dayTables(sheets: readonly SheetWithRows[], index: DayIndex, day: string): DayTable[] {
  const bySheet = new Map<number, Hit[]>();
  for (const hit of index.hits.get(day) ?? []) {
    let list = bySheet.get(hit.sheet);
    if (!list) bySheet.set(hit.sheet, (list = []));
    list.push(hit);
  }
  const out: DayTable[] = [];
  for (const [at, hits] of [...bySheet].sort((a, b) => a[0] - b[0])) {
    const sheet = sheets[at];
    const dates = sheet.columns.filter((column) => column.type === 'date');
    const stages = dateStages(dates);
    const name = nameColumn(sheet);
    const nameOf = (row: number) => (name ? displayCell(name, sheet.rows[row].data[name.key] ?? '').trim() : '') || `Row ${row + 1}`;
    const columns: DayColumn[] = [];
    for (const column of dates) {
      const rows = hits.filter((hit) => hit.key === column.key).map((hit) => hit.row);
      if (!rows.length) continue;
      const names = [...new Set(rows.map(nameOf))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }));
      columns.push({ key: column.key, name: column.name, stage: stages.get(column.key) ?? '', count: rows.length, names });
    }
    const rows = [...new Set(hits.map((hit) => hit.row))];
    out.push({ sheetId: sheet.sheetId, title: sheet.title, icon: sheet.icon, count: rows.length, columns, total: dates.length === 1 ? kilograms(sheet, rows) : '' });
  }
  return out;
}

/** The nearest days before and after this one with something dated on them (none: null). */
export function nearestDays(index: DayIndex, day: string): { before: string | null; after: string | null } {
  let before: string | null = null;
  let after: string | null = null;
  for (const other of index.days) {
    if (other < day) before = other;
    else if (other > day) {
      after = other;
      break;
    }
  }
  return { before, after };
}

/** A day `n` days on from an ISO day (back, when `n` is less than 0). */
export function addDays(day: string, n: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

/** The days a month's calendar shows (`month` = "2026-11"): whole weeks, Monday first, from the week of the 1st to the week of its last day. */
export function monthDays(month: string): string[] {
  const first = `${month}-01`;
  const start = addDays(first, -((new Date(`${first}T00:00:00.000Z`).getUTCDay() + 6) % 7));
  const next = addDays(first, 32).slice(0, 7);
  const last = addDays(`${next}-01`, -1);
  const end = addDays(last, (7 - new Date(`${last}T00:00:00.000Z`).getUTCDay()) % 7);
  const out: string[] = [];
  for (let day = start; day <= end; day = addDays(day, 1)) out.push(day);
  return out;
}

/** A table in a month's timeline: a row of it, with how many of its records the month dates. */
export interface MonthTable {
  sheetId: number;
  title: string;
  kind: string;
  total: number;
}

/** The tables with something dated in the month (`"2026-11"`), in the tables' order, each with its records that month. */
export function monthTables(sheets: readonly SheetWithRows[], index: DayIndex, month: string): MonthTable[] {
  const totals = new Map<number, number>();
  for (const [day, counts] of index.byTable) {
    if (!day.startsWith(month)) continue;
    for (const count of counts) totals.set(count.sheetId, (totals.get(count.sheetId) ?? 0) + count.records);
  }
  return sheets
    .filter((sheet) => totals.has(sheet.sheetId))
    .map((sheet) => ({ sheetId: sheet.sheetId, title: sheet.title, kind: sheet.templateKey ?? sheet.title, total: totals.get(sheet.sheetId) ?? 0 }));
}

/** A month's numbers, as the timeline's left side says them. */
export interface MonthStats {
  /** Records dated in the month. */
  total: number;
  /** Of them, dated after today (a harvest planned ahead…). */
  ahead: number;
  /** The month before, over the same days (to today, in the month today is in), and how this month compares: 0.2 = 20% more; null when it had none. */
  before: number;
  change: number | null;
  /** The day with the most records (the first, on a tie), or null when nothing is dated. */
  busiest: { day: string; records: number } | null;
  /** Records a day over the month's days, and on how many of them anything is dated. */
  average: number;
  activeDays: number;
  days: number;
}

/** The numbers of a month (`"2026-11"`), today being `today`. */
export function monthStats(index: DayIndex, month: string, today: string): MonthStats {
  const days = monthDays(month).filter((day) => day.startsWith(month));
  const records = (day: string) => index.summary.get(day)?.records ?? 0;
  let total = 0;
  let ahead = 0;
  let activeDays = 0;
  let busiest: MonthStats['busiest'] = null;
  for (const day of days) {
    const n = records(day);
    total += n;
    if (day > today) ahead += n;
    if (n) activeDays += 1;
    if (n && (!busiest || n > busiest.records)) busiest = { day, records: n };
  }
  // The same span of the month before: to today's day of the month while this month is under way, else the whole of both.
  const upTo = today.startsWith(month) ? Number(today.slice(8)) : days.length;
  const previous = addMonths(month, -1);
  let before = 0;
  for (const day of monthDays(previous)) {
    if (day.startsWith(previous) && Number(day.slice(8)) <= upTo) before += records(day);
  }
  const now = today.startsWith(month) ? total - ahead : total;
  return {
    total,
    ahead,
    before,
    change: before ? (now - before) / before : null,
    busiest,
    average: days.length ? total / days.length : 0,
    activeDays,
    days: days.length,
  };
}

/** A month (`"2026-11"`) `n` months on (back, when `n` is less than 0). */
export function addMonths(month: string, n: number): string {
  const [year, m] = month.split('-').map(Number);
  const total = year * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

const PLOT_NAMES = ['zone plot', 'zone', 'plot', 'block'];

/** What a table's records are known by on the day: their plot, else their batch, else what each must have written. */
function nameColumn(sheet: SheetWithRows): Column | null {
  const { columns } = sheet;
  const usable = (column: Column) => column.type !== 'date' && column.type !== 'formula' && column.type !== 'yesno' && !column.auto;
  return (
    columns.find((column) => column.type === 'link' && /^'?zones'?\s*\[\s*plot\s*\]$/i.test((column.source ?? '').trim())) ??
    columns.find((column) => usable(column) && PLOT_NAMES.includes(column.name.trim().toLowerCase())) ??
    columns.find((column) => usable(column) && /batch/i.test(column.name)) ??
    columns.find((column) => usable(column) && column.required && column.type !== 'number') ??
    columns.find((column) => usable(column) && (column.type === 'text' || column.type === 'link' || column.type === 'choice')) ??
    null
  );
}

/** A stage's own words: "8 · Harvest (75–150 DAT)" is "Harvest". */
const stageWords = (box: string | undefined) => (box ?? '').replace(/^\s*\d+\s*·\s*/, '').replace(/\s*\([^)]*\)\s*$/, '').trim();

/**
 * Each date column's stage, where its name doesn't already say it ("3rd Date" is in Harvest; "75–150 DAT Harvest" says so itself);
 * two columns still alike (same name, same stage) are told apart by their group, else by number.
 */
function dateStages(dates: readonly Column[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const column of dates) {
    const stage = stageWords(column.box);
    if (stage && !column.name.toLowerCase().includes(stage.toLowerCase())) out.set(column.key, stage);
  }
  const alike = new Map<string, Column[]>();
  for (const column of dates) {
    const id = `${column.name.trim().toLowerCase()}|${out.get(column.key) ?? ''}`;
    alike.set(id, [...(alike.get(id) ?? []), column]);
  }
  for (const same of alike.values()) {
    if (same.length < 2) continue;
    const groups = new Set(same.map((column) => column.group ?? '')).size === same.length;
    same.forEach((column, at) => {
      const own = groups ? (column.group ?? '') : String(at + 1);
      const stage = out.get(column.key);
      out.set(column.key, stage ? `${stage} · ${own}` : own);
    });
  }
  return out;
}

/** The day's kilograms, from the table's first typed column in kg (Harvest yield), when it has one and anything is in it. */
function kilograms(sheet: SheetWithRows, rows: readonly number[]): string {
  const column = sheet.columns.find((item) => item.type === 'number' && (item.unit ?? '').trim().toLowerCase() === 'kg');
  if (!column) return '';
  let sum = 0;
  let any = false;
  for (const row of rows) {
    const value = Number(String(sheet.rows[row].data[column.key] ?? '').replace(/,/g, ''));
    if (!Number.isFinite(value) || String(sheet.rows[row].data[column.key] ?? '').trim() === '') continue;
    sum += value;
    any = true;
  }
  return any ? `${sum.toLocaleString('en-US', { maximumFractionDigits: 1 })} kg` : '';
}

/** Each table's colour in the calendar, by what it is: soft, so a month full of them stays easy to read. */
const TONES: Record<string, string> = {
  harvest: '#d97706',
  'qa-qc-management': '#7c3aed',
  'zone-records': '#16a34a',
  pruning: '#0d9488',
  pesticides: '#e11d48',
  fungicide: '#db2777',
  fertigation: '#2563eb',
  fertilizer: '#4f46e5',
  irrigation: '#0891b2',
  'nursery-batches': '#b45309',
  batches: '#a16207',
  'planting-date': '#65a30d',
  'soil-preparation': '#78716c',
};
const SPARE = ['#475569', '#0e7490', '#9333ea', '#c2410c', '#4d7c0f'];

export function toneOf(kind: string): string {
  if (TONES[kind]) return TONES[kind];
  let hash = 0;
  for (const char of kind) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return SPARE[hash % SPARE.length];
}

/** A table's name as a day's box has room for: a long one by its first word ("QA/QC Management" is "QA/QC"). */
export function shortTitle(title: string): string {
  const name = title.trim();
  return name.length > 10 ? (name.split(/\s+/)[0] ?? name) : name;
}
