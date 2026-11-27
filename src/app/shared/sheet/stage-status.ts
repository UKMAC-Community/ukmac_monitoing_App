import type { Column, Row, SheetWithRows } from '@core/models';
import { buildZoneLayout } from '@shared/map/zone-layout';
import { formatDate, isEntryColumn, isIsoDate, isPlotColumn } from './columns';

/**
 * How far a stage of the farm has come, read from what people have entered in its table (the sidebar shows it):
 *
 * - nothing entered: **Not started**;
 * - a table of planned rounds (each plot's rounds listed up front, a round's day filled in once it is done, or its Applied
 *   ticked where the farm's tab says only whether it was given, or its Status saying so: the Fertilizer tab's Applied,
 *   Upcoming, Missed, Skipped): the share of the rounds that are done, a blank round counting as skipped when a later round
 *   of its plot was done, a round marked not applicable left out; **Done** once no round is left to do. 0 done is still Not
 *   started. A round written as several rows (the Fertilizer tab's row for each fertilizer of it) is one round;
 * - a stage each plot goes through once (Plant Progress, Planting Date): the share of the active plots
 *   (as the Zone Map counts them) with a record; **Done** once every one has;
 * - any other log (Harvest, the nursery, QA/QC…): **In progress** while it has records, there being no plan to measure it against.
 */
export type StageState = 'not-started' | 'in-progress' | 'done';

export interface StageStatus {
  state: StageState;
  /** How far through its plan, 0–99 (null: nothing to measure it against). Done is shown as Done, never as 100%. */
  percent: number | null;
  /** Rounds whose planned day has passed with nothing entered. */
  late: number;
  /** What the status is made of, in words: the sidebar's tooltip. */
  detail: string;
}

/** A stage each plot goes through once: done when every active plot has its record. */
const ONCE_PER_PLOT = new Set(['zone-records', 'planting-date']);

/** A date column that holds a plan, not the day the work was done. */
const PLAN = /\b(plan|planned|due)\b/i;

/** The names a table of rounds gives each round (1st Application, 2nd Pruning…). */
const ROUND = new Set(['application', 'application round', 'round name']);

const clean = (text: string | null | undefined) => (text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** What a row's Status says of it: done, left out on purpose, not done in its time, or still to do. */
export type RowStatus = 'done' | 'skipped' | 'missed' | 'to-do';

/** The words a farm's tab has for them (the Fertilizer tab's item_status: Applied, Upcoming, Missed, Skipped). */
const STATUS_WORDS: Record<string, RowStatus> = {
  applied: 'done',
  done: 'done',
  completed: 'done',
  complete: 'done',
  skipped: 'skipped',
  cancelled: 'skipped',
  canceled: 'skipped',
  missed: 'missed',
  overdue: 'missed',
  upcoming: 'to-do',
  planned: 'to-do',
  pending: 'to-do',
  scheduled: 'to-do',
};

/** A table's Status column (a word for each row), when it has one. */
export function statusColumn(sheet: Pick<SheetWithRows, 'columns'>): Column | undefined {
  return sheet.columns.find((column) => (column.type === 'text' || column.type === 'choice') && clean(column.name) === 'status');
}

/** What a Status cell says (null: nothing, or a word of some other kind). */
export function rowStatus(value: string | undefined): RowStatus | null {
  return STATUS_WORDS[clean(value)] ?? null;
}
const filled = (value: string | undefined) => value !== undefined && value.trim() !== '';
const count = (n: number) => n.toLocaleString('en-US');
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

/** The column that dates a row as done: of the table's own date columns (a plan's left out), the one most filled in. */
export function doneDateColumn(sheet: SheetWithRows): Column | null {
  const dates = sheet.columns.filter((column) => column.type === 'date' && !PLAN.test(column.name));
  let best: Column | null = dates[0] ?? null;
  let most = 0;
  for (const column of dates) {
    const n = sheet.rows.filter((row) => filled(row.data[column.key])).length;
    if (n > most) [best, most] = [column, n];
  }
  return best;
}

/** The active plots (lower-cased), as the Zone Map counts them: every plot of the Zones table in normal use. */
export function activePlots(zones: SheetWithRows | null | undefined): Set<string> {
  const plots = new Set<string>();
  for (const cell of buildZoneLayout(zones ?? null, null).cells) {
    if (cell.usage === 'normal' && cell.plot) plots.add(clean(cell.plot));
  }
  return plots;
}

/** Every table's stage status (by its id), the active plots read from the MAC's Zones table. */
export function stageStatuses(sheets: readonly SheetWithRows[], today: string): Map<number, StageStatus> {
  const zones = sheets.find((sheet) => sheet.templateKey === 'zones') ?? sheets.find((sheet) => clean(sheet.title) === 'zones');
  const active = activePlots(zones);
  return new Map(sheets.map((sheet) => [sheet.sheetId, stageStatus(sheet, active, today)]));
}

/** One table's stage status. */
export function stageStatus(sheet: SheetWithRows, active: ReadonlySet<string>, today: string): StageStatus {
  const entries = sheet.columns.filter(isEntryColumn);
  // A round marked not applicable (Pruning's Applicable = No) is not part of the plan.
  const applicable = sheet.columns.find((column) => column.type === 'yesno' && clean(column.name) === 'applicable');
  const rows = sheet.rows.filter(
    (row) => entries.some((column) => filled(row.data[column.key])) && !(applicable && row.data[applicable.key] === 'false'),
  );
  if (!rows.length) return { state: 'not-started', percent: null, late: 0, detail: 'Nothing entered yet' };

  const date = doneDateColumn(sheet);
  // A round the tab says was given (Fertilizer's applied: TRUE / FALSE, no day) is done too.
  const given = sheet.columns.find((column) => column.type === 'yesno' && clean(column.name) === 'applied');
  // A round the tab gives a word for (Fertilizer's item_status: Applied, Upcoming, Missed, Skipped) is done when it says so.
  const status = statusColumn(sheet);
  const said = (row: Row) => (status ? rowStatus(row.data[status.key]) : null);
  const says = !!status && rows.some((row) => said(row));
  const plot = sheet.columns.find(isPlotColumn);
  const plotOf = (row: Row) => (plot ? clean(row.data[plot.key]) : '');
  const done = (row: Row) => (!!date && filled(row.data[date.key])) || (!!given && row.data[given.key] === 'true') || said(row) === 'done';
  // A table that names its rounds is a plan of rounds even with every one done: it is then Done.
  const round = sheet.columns.find((column) => isEntryColumn(column) && ROUND.has(clean(column.name)));

  if (plot && ONCE_PER_PLOT.has(sheet.templateKey ?? '') && active.size) return coverage(rows, plotOf, active);
  if (plot && (date || given || says) && (round || rows.some((row) => !done(row)))) {
    return rounds(sheet, roundsOf(rows, plotOf, round, done, said), today);
  }

  // The last day so far; a record dated after today is said apart (a plan, or a day typed wrong).
  const days = date ? rows.map((row) => row.data[date.key]?.trim() ?? '').filter(isIsoDate).sort() : [];
  const last = days.filter((day) => day <= today).at(-1);
  const ahead = days.filter((day) => day > today).length;
  const detail = [plural(rows.length, 'record'), ...(last ? [`last ${formatDate(last)}`] : []), ...(ahead ? [`${count(ahead)} dated after today`] : [])];
  return { state: 'in-progress', percent: null, late: 0, detail: detail.join(' · ') };
}

/** A stage each plot goes through once: how many of the active plots have a record. */
function coverage(rows: readonly Row[], plotOf: (row: Row) => string, active: ReadonlySet<string>): StageStatus {
  const covered = new Set(rows.map(plotOf).filter((plot) => active.has(plot)));
  if (covered.size >= active.size) return { state: 'done', percent: null, late: 0, detail: `Every active plot (${count(active.size)}) has a record` };
  const left = active.size - covered.size;
  return {
    state: covered.size ? 'in-progress' : 'not-started',
    percent: Math.min(99, Math.floor((covered.size / active.size) * 100)),
    late: 0,
    detail: `${count(covered.size)} of ${count(active.size)} active plots have a record · ${plural(left, 'plot')} without one`,
  };
}

/** A round of a plot as the table has it: its rows (one, or a row for each thing given in it), and how it stands. */
interface Round {
  plot: string;
  rows: Row[];
  /** Done: nothing of it is left to do, and something of it was done. Skipped: the tab says so of all of it. */
  state: 'done' | 'skipped' | 'open';
  /** The tab says it was not done in its time. */
  missed: boolean;
}

/**
 * The rows as rounds, in the table's order: the rows of one round of a plot (the Fertilizer tab's row for each fertilizer
 * of it) are one round, done once none of them is left to do; a table with no round to name keeps a round for each row.
 */
function roundsOf(
  rows: readonly Row[],
  plotOf: (row: Row) => string,
  round: Column | undefined,
  done: (row: Row) => boolean,
  said: (row: Row) => RowStatus | null,
): Round[] {
  const groups = new Map<string, Row[]>();
  rows.forEach((row, index) => {
    const name = round ? clean(row.data[round.key]) : '';
    const key = name ? `${plotOf(row)}\u0000${name}` : `row ${index}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  });
  return [...groups.values()].map((group) => {
    const left = group.filter((row) => !done(row) && said(row) !== 'skipped');
    const state = left.length ? 'open' : group.some(done) ? 'done' : 'skipped';
    return { plot: plotOf(group[0]), rows: group, state, missed: left.some((row) => said(row) === 'missed') };
  });
}

/** A table of planned rounds: how many are done, skipped (the tab says so, or a later round of the plot was done), left to do and late. */
function rounds(sheet: SheetWithRows, list: readonly Round[], today: string): StageStatus {
  const planned = sheet.columns.find((column) => column.type === 'date' && PLAN.test(column.name));
  // Each plot's last round done: a blank round before it was skipped.
  const lastDone = new Map<string, number>();
  list.forEach((round, index) => {
    if (round.state === 'done' && round.plot) lastDone.set(round.plot, index);
  });
  let doneCount = 0;
  let skipped = 0;
  let late = 0;
  list.forEach((round, index) => {
    if (round.state === 'done') doneCount++;
    else if (round.state === 'skipped' || (lastDone.get(round.plot) ?? -1) > index) skipped++;
    else {
      const due = planned ? round.rows.map((row) => (row.data[planned.key] ?? '').trim()).find(isIsoDate) ?? '' : '';
      if (round.missed || (isIsoDate(due) && due < today)) late++;
    }
  });
  const left = list.length - doneCount - skipped;
  const lateText = late ? ` · ${count(late)} late` : '';
  if (!doneCount) return { state: 'not-started', percent: 0, late, detail: `${plural(list.length, 'round')} planned, none done yet${lateText}` };
  const parts = [`${count(doneCount)} of ${plural(list.length, 'round')} done`, ...(skipped ? [`${count(skipped)} skipped`] : [])];
  if (!left) return { state: 'done', percent: null, late: 0, detail: parts.join(' · ') };
  return {
    state: 'in-progress',
    percent: Math.min(99, Math.floor(((doneCount + skipped) / list.length) * 100)),
    late,
    detail: [...parts, `${count(left)} to do`].join(' · ') + lateText,
  };
}
