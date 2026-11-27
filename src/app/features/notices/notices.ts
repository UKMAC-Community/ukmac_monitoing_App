import type { GoogleLink, SheetWithRows } from '@core/models';
import { qaqcChecks, zoneRows } from '@features/data-check/qa-qc-checks';

/**
 * What needs this person's attention, as the bell on the icon rail lists it (the web system's notification bell): an app update
 * waiting, problems the Data Check found, and Google Sheets that failed to be read or have not been for a day. `warning` and
 * `danger` count on the bell; `info` is listed but not counted.
 */
export interface Notice {
  id: string;
  tone: 'danger' | 'warning' | 'info';
  icon: string;
  title: string;
  detail: string;
  /** Where clicking it goes. */
  link: unknown[];
  /** The MAC it is about (none for the app's own, such as an update), named when every MAC's are listed. */
  mac?: { macId: number; code: string; name: string };
}

export interface NoticeInput {
  /** The open MAC's id and tables (none when no MAC is open: only the update is told then). */
  macId: number | null;
  sheets: readonly SheetWithRows[];
  links: readonly GoogleLink[];
  /** Tables whose last read failed, and why. */
  failures: ReadonlyMap<number, string>;
  /** The app's update: a version offered, one installed and waiting for the next open, a package of screens waiting. */
  update: { offered: string | null; installed: string | null; screens: string | null };
  today: string;
  now: number;
}

/** A read this old (ms) is told as old. */
export const STALE_MS = 24 * 3_600_000;
/** How many tables or zones a notice names before "and 2 more". */
const NAMED = 3;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function named(names: string[]): string {
  const shown = names.slice(0, NAMED).join(', ');
  return names.length > NAMED ? `${shown} and ${names.length - NAMED} more` : shown;
}

/** The open MAC's notices and the app's update (no MAC open: the update only). */
export function notices(input: NoticeInput): Notice[] {
  return input.macId === null ? appNotices(input.update, null) : [...appNotices(input.update, input.macId), ...macNotices({ ...input, macId: input.macId })];
}

/** A MAC to tell about, with its tables. */
export interface NoticeMac {
  macId: number;
  macCode: string;
  macName: string;
  sheets: readonly SheetWithRows[];
}

/** Every MAC's notices and the app's update, each MAC's named on its notices. `openMacId`: where Settings opens for the update. */
export function allNotices(input: Omit<NoticeInput, 'macId' | 'sheets'> & { macs: readonly NoticeMac[]; openMacId: number | null }): Notice[] {
  const out = appNotices(input.update, input.openMacId);
  for (const mac of input.macs) {
    const about = { macId: mac.macId, code: mac.macCode, name: mac.macName };
    for (const item of macNotices({ ...input, macId: mac.macId, sheets: mac.sheets })) out.push({ ...item, id: `${mac.macId}:${item.id}`, mac: about });
  }
  return out;
}

/** The app's own: an update offered or installed, new screens. Settings opens inside the open MAC. */
export function appNotices(update: NoticeInput['update'], macId: number | null): Notice[] {
  const out: Notice[] = [];
  const settings: unknown[] = macId === null ? ['/settings'] : ['/mac', macId, 'settings'];
  if (update.offered) out.push({ id: 'update', tone: 'warning', icon: 'download', title: `Version ${update.offered} is ready`, detail: 'Open Settings to update the app.', link: settings });
  else if (update.installed) out.push({ id: 'update', tone: 'warning', icon: 'download', title: `Version ${update.installed} is installed`, detail: 'It starts the next time the app is opened.', link: settings });
  if (update.screens) out.push({ id: 'screens', tone: 'info', icon: 'refresh', title: 'New screens are ready', detail: `Version ${update.screens} shows at the next page change.`, link: settings });
  return out;
}

/** One MAC's: its Data Check problems and its Google Sheets that failed or are old. */
export function macNotices(input: NoticeInput & { macId: number }): Notice[] {
  const out: Notice[] = [];
  const { macId } = input;

  // Data Check: a table whose checks found problems, and the zones the plan and QA/QC count differently.
  for (const table of qaqcChecks(input.sheets, input.today)) {
    if (!table.problems) continue;
    const worst = table.lines.filter((line) => !line.cannot && line.findings.length).sort((a, b) => b.findings.length - a.findings.length)[0];
    out.push({
      id: `check-${table.sheetId}`,
      tone: 'warning',
      icon: 'alert',
      title: `${table.title}: ${plural(table.problems, 'problem')} in the Data Check`,
      detail: worst?.bad ?? '',
      link: ['/mac', macId, 'data-check'],
    });
  }
  const differing = zoneRows(input.sheets).filter((zone) => zone.status === 'differs');
  if (differing.length) {
    out.push({
      id: 'zones-differ',
      tone: 'warning',
      icon: 'alert',
      title: `${plural(differing.length, 'zone')} counted differently in Plant Progress and QA/QC`,
      detail: named(differing.map((zone) => zone.plot)),
      link: ['/mac', macId, 'data-check'],
    });
  }

  // Google Sheets: a read that failed, and tables not read for a day (a link the app made to write to is not read, so it is left out).
  const titles = new Map(input.sheets.map((sheet) => [sheet.sheetId, sheet.title]));
  const failed: string[] = [];
  for (const [sheetId, why] of input.failures) {
    const title = titles.get(sheetId);
    if (title) failed.push(`${title} (${why})`);
  }
  if (failed.length) {
    out.push({ id: 'sync-failed', tone: 'danger', icon: 'cloud-check', title: `${plural(failed.length, 'table')} could not be read from Google`, detail: named(failed), link: ['/mac', macId] });
  }
  const old: string[] = [];
  for (const link of input.links) {
    if (link.macId !== macId || link.origin === 'app' || !titles.has(link.sheetId) || input.failures.has(link.sheetId)) continue;
    const at = link.lastSyncedAt ? new Date(`${link.lastSyncedAt.replace(' ', 'T')}Z`).getTime() : null;
    if (at === null || input.now - at > STALE_MS) old.push(titles.get(link.sheetId)!);
  }
  if (old.length) {
    out.push({ id: 'sync-old', tone: 'warning', icon: 'cloud-check', title: `${plural(old.length, 'table')} not read from Google for over a day`, detail: named(old), link: ['/mac', macId] });
  }
  return out;
}

/** What the bell's badge counts: everything but the `info` ones. */
export function noticeCount(list: readonly Notice[]): number {
  return list.filter((item) => item.tone !== 'info').length;
}

/** How much a notice matters, as the Notifications page says it. */
export type Importance = 'high' | 'medium' | 'low';

export interface ImportanceLevel {
  key: Importance;
  label: string;
  /** What it means: the importance badge's tooltip. */
  about: string;
}

/** A failure (a Google read) is High, what needs a look (an update, the Data Check, an old read) Medium, news (new screens) Low. */
export const IMPORTANCE: Readonly<Record<Notice['tone'], ImportanceLevel>> = {
  danger: { key: 'high', label: 'High', about: 'Something failed: see to it first' },
  warning: { key: 'medium', label: 'Medium', about: 'Needs a look' },
  info: { key: 'low', label: 'Low', about: 'For your information; not counted on the bell' },
};

/** The levels, the most important first. */
export const IMPORTANCE_LEVELS: readonly ImportanceLevel[] = [IMPORTANCE.danger, IMPORTANCE.warning, IMPORTANCE.info];

const RANK: Record<Importance, number> = { high: 0, medium: 1, low: 2 };

/** The list, the most important first (in the order told within a level). */
export function byImportance(list: readonly Notice[]): Notice[] {
  return [...list].sort((a, b) => RANK[IMPORTANCE[a.tone].key] - RANK[IMPORTANCE[b.tone].key]);
}
