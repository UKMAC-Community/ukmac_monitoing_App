import type { Column, Row, SheetWithRows } from '@core/models';
import { displayCell, isRemarkColumn } from '@shared/sheet/columns';
import { rowStatus, statusColumn, type RowStatus } from '@shared/sheet/stage-status';
import { isBlank } from './missing-data';

/**
 * A table of applications (Fungicide: a row for each plot's 1st, 2nd… application) seen the other way round: a row for each plot,
 * the applications along the top (1st Application, 2nd Application…) and under each what was done (disease, date, chemical, dose).
 * Only a way to look at the rows: nothing is changed or saved.
 */

const clean = (text: string | undefined) => (text ?? '').trim().toLowerCase().replace(/[_\s]+/g, ' ');

/** A column of the table by any of its names (its own, or one it answers to). */
function find(sheet: Pick<SheetWithRows, 'columns'>, ...names: string[]): Column | undefined {
  const wanted = names.map(clean);
  return sheet.columns.find((column) => [column.name, ...(column.aliases ?? [])].some((name) => wanted.includes(clean(name))));
}

export interface ApplicationLayout {
  plot: Column;
  application: Column;
  /**
   * What is told of each application, in the table's order: every column but the plot, the application and the ID. Of a table
   * that writes an application as a row for each thing given (see `itemColumns`), only what reads on one line: its status,
   * its dates, what was given, how much, and its notes.
   */
  fields: Column[];
  /** The field that says how the application stands (its Status), drawn as a badge in the colour of what it says. */
  status?: Column;
  /** Fields shown even where nothing is entered yet (the farm's sheet has the column: its plan date, actual date, note), by key. */
  always?: ReadonlySet<string>;
  /** What a field is called here, where that is not the column's own name (its Date is the Actual date), by key. */
  labels?: Readonly<Record<string, string>>;
}

/** How an application stands, as a badge says it: given, still to come, not given in its time, or only partly given. */
export type ApplicationTone = 'success' | 'neutral' | 'danger' | 'warning';

/** The columns the view needs: the plot, the application, and what's told of it. None: the table isn't of applications. */
export function applicationLayout(sheet: Pick<SheetWithRows, 'columns'>): ApplicationLayout | null {
  // Pruning names its rounds the same way (1st Pruning, 2nd Pruning…): its Round name is its application.
  const application = find(sheet, 'Application', 'Application round', 'application_round') ?? find(sheet, 'Round name', 'round_name');
  const plot = find(sheet, 'Zone', 'Zone plot', 'zone_plot', 'Plot');
  if (!application || !plot || application.key === plot.key) return null;
  // A round's number beside its name (Pruning's Round: 1 for the 1st Pruning) says nothing its heading doesn't.
  const roundNumber = find(sheet, 'Round', 'Pruning round', 'pruning_round', 'pruning_round_type_id');
  const fields = sheet.columns.filter((column) => column.key !== plot.key && column.key !== application.key && column.key !== roundNumber?.key && !column.auto);
  return fields.length ? { application, fields, plot } : null;
}

export interface ApplicationLine {
  plot: string;
  /**
   * What was done in each application (by its name): each field's text. An application written as several rows (the Fertilizer
   * tab's row for each fertilizer of it) has a line for each row under every field, in the rows' order, so they read across.
   */
  done: Map<string, Record<string, string>>;
  /** Each application's fields with nothing entered in its row (by key); in none of its rows, when it has several. */
  empty: Map<string, ReadonlySet<string>>;
  /** The colour of each application's status (by its name), where the table has one. */
  tone?: Map<string, ApplicationTone>;
}

export interface ApplicationPivot {
  layout: ApplicationLayout;
  /** The applications along the top: 1st, 2nd, … (by their number, else as named). */
  rounds: string[];
  lines: ApplicationLine[];
  /** The rows that name an application but no plot: on no line (they are in the table seen row by row). */
  unplaced: number;
}

const numberOf = (round: string) => {
  const match = /\d+/.exec(round);
  return match ? Number(match[0]) : Number.POSITIVE_INFINITY;
};

/** 1st, 2nd, 3rd, 4th … 11th, 12th, 13th … 21st. */
const ordinal = (n: number) => {
  const ends = n % 100;
  return `${n}${ends >= 11 && ends <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
};

/** What a round is called on a table that names it otherwise than "Application" (by the template the table is from). */
const ROUND_WORDS: Record<string, string> = { fertigation: 'Fertilizer Application', pruning: 'Pruning' };

/**
 * An application as its heading names it. A sheet that only numbers its rounds (the Fertilizer tab's 1, 2, 3) has them named
 * as the others are: 1st Fertilizer Application on Fertigation, 1st Application elsewhere. A round with a name keeps it.
 */
export function applicationName(round: string, templateKey?: string | null): string {
  return /^\d+$/.test(round) ? `${ordinal(Number(round))} ${ROUND_WORDS[templateKey ?? ''] ?? 'Application'}` : round;
}

/** The rows as a line for each plot (in the order the plots first appear) and an application for each column. */
export function applicationPivot(sheet: Pick<SheetWithRows, 'columns'> & Partial<Pick<SheetWithRows, 'templateKey'>>, rows: readonly Row[]): ApplicationPivot | null {
  const layout = applicationLayout(sheet);
  if (!layout) return null;
  const rounds = new Set<string>();
  // Each plot's rows, application by application, in the order the plots and the rows come.
  const plots = new Map<string, Map<string, Row[]>>();
  let unplaced = 0;
  for (const row of rows) {
    const round = (row.data[layout.application.key] ?? '').trim();
    const plot = (row.data[layout.plot.key] ?? '').trim();
    if (!round && !plot) continue;
    // No plot to put it on the line of (the rows of several plots would run together on one line with no name).
    if (!plot) {
      unplaced += 1;
      continue;
    }
    const name = round ? applicationName(round, sheet.templateKey) : 'No application';
    rounds.add(name);
    const applications = plots.get(plot) ?? new Map<string, Row[]>();
    plots.set(plot, applications);
    applications.set(name, [...(applications.get(name) ?? []), row]);
  }
  // A row for each thing given in an application (the Fertilizer tab's row for each fertilizer): told on one line, as the
  // farm's own sheet has it (Fish, Urea, DAP under Component; 5L, 3kg, 3kg under Quantity).
  const items = itemColumns(sheet);
  const itemised = !!items && [...plots.values()].some((applications) => [...applications.values()].some((group) => group.length > 1));
  const shown: ApplicationLayout = itemised ? itemLayout(layout, items) : layout;
  const lines: ApplicationLine[] = [...plots].map(([plot, applications]) => {
    const line: ApplicationLine = { done: new Map(), empty: new Map(), plot, tone: new Map() };
    for (const [name, group] of applications) {
      const done = itemised ? itemTexts(shown.fields, items, group) : rowTexts(shown.fields, group);
      line.done.set(name, done);
      // With nothing entered in any of its rows (what a list shows of the plan is no entry).
      line.empty.set(name, new Set(shown.fields.filter((field) => group.every((row) => isBlank(row.data[field.key]))).map((field) => field.key)));
      const tone = itemised && items.status ? toneOf(group, items.status) : null;
      if (tone) line.tone!.set(name, tone);
    }
    return line;
  });
  return {
    layout: shown,
    lines,
    rounds: [...rounds].sort((a, b) => numberOf(a) - numberOf(b) || a.localeCompare(b, 'en', { numeric: true })),
    unplaced,
  };
}

/** Each field's text for an application: its row's, or (several rows, no list to make of them) a line for each row, so they read across. */
function rowTexts(fields: readonly Column[], group: readonly Row[]): Record<string, string> {
  return Object.fromEntries(
    fields.map((field) => {
      const text = group.map((row) => displayCell(field, row.data[field.key])).join('\n');
      // Nothing in any of the rows is empty, not a run of empty lines.
      return [field.key, text.trim() ? text : ''];
    }),
  );
}

/** The columns of a table that writes an application as a row for each thing given in it (the Fertilizer tab since 2026-11-26). */
interface ItemColumns {
  /** What was given (Fertilizer, the tab's component). */
  item: Column;
  quantity?: Column;
  unit?: Column;
  planned?: Column;
  plannedUnit?: Column;
  plannedDate?: Column;
  /** The plot's planting day (the tab's planting_date since 2026-11-27): the plot's, the same in every application, so not one of its dates. */
  plantingDate?: Column;
  status?: Column;
}

function itemColumns(sheet: Pick<SheetWithRows, 'columns'>): ItemColumns | null {
  const item = find(sheet, 'Fertilizer', 'Component', 'component');
  if (!item) return null;
  return {
    item,
    quantity: find(sheet, 'Quantity', 'Applied quantity', 'applied_qty'),
    unit: find(sheet, 'Unit', 'Applied unit', 'applied_unit'),
    planned: find(sheet, 'Planned quantity', 'planned_qty'),
    plannedUnit: find(sheet, 'Planned unit', 'planned_unit'),
    plannedDate: find(sheet, 'Planned date', 'Plan date', 'planned_date', 'plan_date'),
    plantingDate: find(sheet, 'Planting date', 'planting_date'),
    status: statusColumn(sheet),
  };
}

/**
 * What such a table tells of an application on one line, in the order the farm's sheet has it: the plan date, the actual date, what
 * was given (its component), how much, the note, and (first) how the application stands. The sheet's columns show even where
 * nothing is entered in them yet.
 */
function itemLayout(layout: ApplicationLayout, items: ItemColumns): ApplicationLayout {
  const has = (column: Column | undefined): column is Column => !!column && layout.fields.some((field) => field.key === column.key);
  const dates = layout.fields.filter((field) => field.type === 'date');
  const planDate = has(items.plannedDate) ? items.plannedDate : undefined;
  const actual = dates.filter((field) => field.key !== planDate?.key && field.key !== items.plantingDate?.key);
  const notes = layout.fields.filter((field) => isRemarkColumn(field));
  const fields = [...[items.status].filter(has), ...(planDate ? [planDate] : []), ...actual, ...[items.item, items.quantity].filter(has), ...notes];
  return {
    ...layout,
    fields,
    status: items.status,
    always: new Set(fields.filter((field) => field.key !== items.status?.key).map((field) => field.key)),
    labels: Object.fromEntries(actual.map((field) => [field.key, 'Actual date'])),
  };
}

/** An amount with its unit, as the farm writes it: 5L, 350g. */
function amount(row: Row, quantity: Column | undefined, unit: Column | undefined): string {
  const number = quantity ? displayCell(quantity, row.data[quantity.key]) : '';
  return number ? `${number}${unit ? (row.data[unit.key] ?? '').trim() : ''}` : '';
}

/** Each field's text for an application of several rows: a list, in the rows' order, so a quantity is found by its fertilizer's place. */
function itemTexts(fields: readonly Column[], items: ItemColumns, group: readonly Row[]): Record<string, string> {
  const list = (texts: string[]) => (texts.some(Boolean) ? texts.map((text) => text || '–').join(', ') : '');
  const once = (texts: string[]) => [...new Set(texts.filter(Boolean))].join(', ');
  return Object.fromEntries(
    fields.map((field) => {
      if (field.key === items.item.key) return [field.key, list(group.map((row) => displayCell(field, row.data[field.key])))];
      // How much, as the sheet's Quantity says it: what was applied, and for what is still to come, what the plan has.
      if (field.key === items.quantity?.key) return [field.key, list(group.map((row) => amount(row, items.quantity, items.unit) || amount(row, items.planned, items.plannedUnit)))];
      if (field.key === items.status?.key) return [field.key, statusText(group, field)];
      // A date or a note: each one said once.
      return [field.key, once(group.map((row) => displayCell(field, row.data[field.key])))];
    }),
  );
}

/** The tab's own words for an application's rows, each with how many rows say it (in the order they first come). */
function statusWords(group: readonly Row[], status: Column): Map<string, { word: string; rows: number }> {
  const words = new Map<string, { word: string; rows: number }>();
  for (const row of group) {
    const word = (row.data[status.key] ?? '').trim();
    if (!word) continue;
    const kept = words.get(word.toLowerCase()) ?? { word, rows: 0 };
    kept.rows += 1;
    words.set(word.toLowerCase(), kept);
  }
  return words;
}

/** An application's status in the tab's words: the one all its rows have (Applied), or each with its rows (5 Applied · 1 Skipped). */
function statusText(group: readonly Row[], status: Column): string {
  const words = [...statusWords(group, status).values()];
  return words.length === 1 ? words[0].word : words.map((item) => `${item.rows} ${item.word}`).join(' · ');
}

/** The colour of that: given in green, still to come in grey, something not given in its time in red, anything in between in amber. */
function toneOf(group: readonly Row[], status: Column): ApplicationTone | null {
  const kinds = new Set<RowStatus | 'other'>([...statusWords(group, status).keys()].map((word) => rowStatus(word) ?? 'other'));
  if (!kinds.size) return null;
  if (kinds.has('missed')) return 'danger';
  if (kinds.size > 1 || kinds.has('skipped')) return 'warning';
  return kinds.has('done') ? 'success' : 'neutral';
}

/** A date that holds a plan (Planned date), not the day the work was done. */
const PLAN_DATE = /\b(plan|planned|due)\b/i;

/**
 * The fields of an application in the order they are shown: the dates first, the plan date right before the day it was done so the two
 * read side by side (whichever of them the application folds to), then the rest in the table's order. Where there is no date, the
 * field it folds to (`first`) leads. A table with a status keeps the layout's own order (the sheet's: status, plan date, actual date,
 * what, how much, note), which already has them together.
 */
export function shownOrder(layout: ApplicationLayout, first: Column | undefined): Column[] {
  const fields = layout.fields;
  if (layout.status || !first) return fields;
  const dates = fields.filter((field) => field.type === 'date');
  const lead = dates.length ? [...dates.filter((field) => PLAN_DATE.test(field.name)), ...dates.filter((field) => !PLAN_DATE.test(field.name))] : [first];
  return [...lead, ...fields.filter((field) => !lead.some((item) => item.key === field.key))];
}

/**
 * A field of a plot's application missing, as the Data Check counts it: its row is there and has nothing in a column a person
 * fills in (`gaps`: the columns with a gap, as the Missing data button gives them). An application with no row at all for the
 * plot is not a gap: there is no record to fill in.
 */
export function isGap(line: ApplicationLine, round: string, key: string, gaps: ReadonlyMap<string, number>): boolean {
  return gaps.has(key) && !!line.empty.get(round)?.has(key);
}

/** The fields of a plot's application that are missing (by key, in the table's order). */
export function gapsOf(pivot: ApplicationPivot, line: ApplicationLine, round: string, gaps: ReadonlyMap<string, number>): Column[] {
  return pivot.layout.fields.filter((field) => isGap(line, round, field.key, gaps));
}

/**
 * Only the plots missing something, each with all its applications (so a gap is seen beside what was done), the applications
 * along the top as they were.
 */
export function withGaps(pivot: ApplicationPivot, gaps: ReadonlyMap<string, number>): ApplicationPivot {
  const missing = (line: ApplicationLine) => [...line.empty.values()].some((keys) => [...keys].some((key) => gaps.has(key)));
  return { ...pivot, lines: pivot.lines.filter(missing) };
}

/**
 * The view without some of its columns: those the page leaves out (nothing entered in any row, as the table seen row by row
 * leaves them out). A folded application then keeps the date that has something in it. Were every column left out, all stay.
 */
export function withoutColumns(pivot: ApplicationPivot, keys: ReadonlySet<string>): ApplicationPivot {
  const fields = pivot.layout.fields.filter((field) => !keys.has(field.key) || pivot.layout.always?.has(field.key));
  return fields.length && fields.length < pivot.layout.fields.length ? { ...pivot, layout: { ...pivot.layout, fields } } : pivot;
}
