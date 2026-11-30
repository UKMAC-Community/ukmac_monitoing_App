import type { FileLayout } from '@shared/excel/file-layout';

/** The local backend's shapes (src-tauri/src/model.rs), as the app uses them. */

export type ColumnType =
  | 'text'
  | 'number'
  | 'percentage'
  | 'date'
  | 'choice'
  | 'yesno'
  | 'link'
  | 'formula';

export interface Column {
  /** `c1`, `c2`, …: never reused, so a renamed or moved column keeps its cells. Blank: new. */
  key: string;
  name: string;
  type: ColumnType;
  unit?: string;
  group?: string;
  box?: string;
  /** A choice column's values. */
  options?: string[];
  /** A formula column's formula: `=[Live plant] * 2`. */
  formula?: string;
  /** A link column's source: another table's column, `'Zones'[Plot]`. */
  source?: string;
  required?: boolean;
  width?: number;
  note?: string;
  /** Other names the column answers to when a file's headers are matched to a table's columns ("Block" for Zone). */
  aliases?: string[];
  /** The least a number or percentage may be, and the most: a value outside is drawn red, not refused. */
  min?: number;
  max?: number;
  /** An ID: a number the app gives each row (1, 2, 3…), never typed or changed. */
  auto?: boolean;
}

/** A column an earlier version of a template had and the template no longer has. */
export interface RetiredColumn {
  box?: string;
  group?: string;
  name: string;
}

/** What a template gives a table made from it: its columns now, and those it dropped since. */
export interface TemplateColumns {
  columns: Column[];
  retired: RetiredColumn[];
}

export interface Mac {
  macId: number;
  macUuid: string;
  macName: string;
  macCode: string;
  macLocation: string | null;
  latitude: number | null;
  longitude: number | null;
  startDate: string | null;
  endDate: string | null;
  crop: string;
  note: string | null;
  createdAt: string;
  updatedAt: string;
  sheetCount: number;
  rowCount: number;
  /**
   * What the signed-in person may do on this farm (server version, docs/SERVER.md): `admin` or `developer` (the account's
   * role, for people who see every farm), else the farm's own role, `manager`, `farm_staff` or `visitor`. Null: not known.
   */
  myRole: string | null;
}

export interface MacInput {
  macName: string;
  macCode: string;
  macLocation?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  startDate?: string | null;
  endDate?: string | null;
  crop?: string | null;
  note?: string | null;
  useTemplate?: boolean;
}

export type Cells = Record<string, string>;

export interface Row {
  rowId: number;
  sheetId: number;
  position: number;
  data: Cells;
  importId: number | null;
  createdAt: string;
  updatedAt: string;
  /** The server's version of the row (it goes up with each change); 0 for a row not saved yet. */
  version: number;
  /** Who added the row and who changed it last (their email), as the server says. */
  createdBy: string | null;
  updatedBy: string | null;
}

export interface Sheet {
  sheetId: number;
  macId: number;
  title: string;
  heading: string;
  icon: string | null;
  about: string;
  templateKey: string | null;
  columns: Column[];
  /** Its KPI cards, charts and summaries; null: the suggested ones. */
  dashboard: Dashboard | null;
  displayOrder: number;
  rowCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SheetWithRows extends Sheet {
  rows: Row[];
}

export interface Workbook {
  mac: Mac;
  sheets: SheetWithRows[];
}

export interface ImportRecord {
  importId: number;
  sheetId: number;
  fileName: string;
  mode: 'append' | 'replace';
  rowCount: number;
  rowsLeft: number;
  importedAt: string;
}

export interface CellChange {
  rowId: number;
  key: string;
  value: string | null;
  /** The row's version the edit was made on (the server refuses it if the row changed since). Filled in by WorkbookStore. */
  version?: number;
}

/** What a saved MAC file holds, and whether this computer already has that MAC (src-tauri/src/macfile.rs). */
export interface MacFilePeek {
  macName: string;
  macCode: string;
  macLocation: string | null;
  /** UTC, `YYYY-MM-DD HH:MM:SS`. */
  exportedAt: string;
  sheets: number;
  rows: number;
  /** The file has no rows: its tables are read from Google once it is opened. */
  linksOnly: boolean;
  /** How many of its tables are linked to a Google Sheet. */
  linkedTables: number;
  /** The Google Sheets it points at, each once. */
  spreadsheets: { id: string; title: string }[];
  /** The MAC here that this file is a copy of (the same MAC, saved before). */
  sameMac: { macId: number; macName: string; macCode: string; sheetCount: number; rowCount: number; updatedAt: string } | null;
  /** Another MAC here has this file's code, so a copy gets a new one. */
  codeTaken: boolean;
}

/** A MAC nobody has yet (made before accounts), and the Google Sheets its tables are linked to. */
export interface UnownedMac {
  macId: number;
  macName: string;
  spreadsheetIds: string[];
}

export interface SavedMacFile {
  sheets: number;
  /** Always 0: a saved file has no rows. */
  rows: number;
  bytes: number;
  /** Tables linked to a Google Sheet (read from there when the file is opened). */
  linked: number;
  /** Tables that hold rows here but aren't linked to Google, so they arrive empty. */
  emptyOnOpen: string[];
}

export interface MadeMacKey {
  key: string;
  sheets: number;
  /** Tables linked to a Google Sheet (read from there when the key is used). */
  linked: number;
  /** Tables that hold rows here but aren't linked to Google, so they arrive empty. */
  emptyOnOpen: string[];
}

export interface ImportedMac {
  mac: Mac;
  sheets: number;
  rows: number;
  /** Tables linked to a Google Sheet: their rows are read from there next. */
  linked: number;
  /** Tables with neither a Google link nor rows (the map is not one of them). */
  empty: number;
  /** The file's code was another MAC's here, so this one got `mac.macCode`. */
  codeChanged: boolean;
  /** With replace: the MAC here that was taken out. */
  replacedMacId: number | null;
}

export interface DatabaseInfo {
  path: string;
  sizeBytes: number;
}

// ------------------------------------------------------------- Google Sheets

/** Where Google sign-in stands (src-tauri/src/google.rs). */
export interface GoogleStatus {
  /** A Google client is there (saved on this Mac, or built into the app), so signing in can start. */
  configured: boolean;
  /** The app has a client built in: it is used while none is saved on this Mac. */
  builtIn: boolean;
  signedIn: boolean;
  clientId: string;
  hasSecret: boolean;
  email: string | null;
  name: string | null;
}

/** A Google Sheet (or an Excel file kept in Drive) in the user's Drive. */
export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string | null;
  owner: string | null;
}

/** A table kept in step with a tab of a Google Sheet. */
export interface GoogleLink {
  linkId: number;
  sheetId: number;
  macId: number;
  macName: string;
  tableTitle: string;
  spreadsheetId: string;
  spreadsheetTitle: string;
  tabTitle: string;
  /** The tab's headers (normalized) → the key of the table column each fills. */
  headerMap: Record<string, string>;
  /** UTC, `YYYY-MM-DD HH:MM:SS`; null: not read yet. */
  lastSyncedAt: string | null;
  lastRowCount: number;
  /** Where the tab's column names and data are, when the person said; null: found on each read. */
  layout: FileLayout | null;
  /** `app`: a sheet this app made from the table and writes to (never read from). */
  origin?: string | null;
}

export interface GoogleLinkInput {
  sheetId: number;
  spreadsheetId: string;
  spreadsheetTitle: string;
  tabTitle: string;
  headerMap: Record<string, string>;
  /** The rows the table was just filled with. */
  rowCount?: number;
  /** Where the tab's column names and data are, when the person said (none: found on each read). */
  layout?: FileLayout | null;
}

// ------------------------------------------------------------- dashboards

/** How a KPI reduces its column, as Power BI's card does. `list`: a summary table's own — the distinct values, written out (A-01, A-02…). */
export type KpiAggregate = 'count' | 'count_values' | 'distinct' | 'sum' | 'average' | 'min' | 'max' | 'list';
export type KpiVisual = 'card' | 'column' | 'stacked' | 'bar' | 'line' | 'area' | 'waterfall' | 'pie' | 'pie3d' | 'donut' | 'treemap' | 'funnel' | 'radar' | 'gauge' | 'lollipop' | 'dot' | 'pareto' | 'polar';
/**
 * A chart's or summary's groups: the group column's values, or its dates' months or years; `zone`: a plot column's
 * plots by the zone number each has in the table they come from (Zones), for a table with no Zone number column of its own.
 */
export type GroupPart = 'value' | 'month' | 'year' | 'zone';

export interface Kpi {
  id: string;
  title: string;
  /** The column worked out (its key); '' with `count`: the rows. */
  column: string;
  aggregate: KpiAggregate;
  visual: KpiVisual;
  /** A chart's group column (its key). */
  groupBy: string;
  groupPart: GroupPart;
  goal: number | null;
  higherIsBetter: boolean;
  decimals: number | null;
  /** A stacked column chart's other values, stacked on `column`'s (a chart of any other type shows only `column`). */
  more?: SummaryMeasure[];
  /** Ways to group the same chart (by batch, by month): its tile shows a switch of them, and opens on the first. */
  views?: KpiView[];
  /** A column chart of dates drawn as a timeline: every day from the first to the last, a day with no rows left empty. */
  timeline?: boolean;
  /** A timeline that leaves the days with no rows out: only the days there are, in date order. */
  daysOnly?: boolean;
  /** The chart takes a whole line of the dashboard to itself. */
  wide?: boolean;
  /** A box beside the chart holding the chart's own total, under this name ("Total yield (kg)"). */
  total?: string;
  /** A stacked column chart also draws the total of each stack as a line over the columns. */
  totalLine?: boolean;
  /** The chart groups by zone number: each column or bar takes its zone's colour, as the Zone Map paints it. */
  zoneColours?: boolean;
  /** A pie, donut or 3D pie writes each slice's name and share in the slice, not on fine lines out to its sides (Format → Labels → Inside). */
  labelsInside?: boolean;
  /** A card's sum also adds these columns (their keys): the plants used = planted + replanted. */
  plus?: string[];
  /** A card worked out over the groups, not the rows: the average / smallest / largest total of a group (a day), the empty groups left out. */
  perGroup?: { groupBy: string; groupPart: GroupPart };
  /** A card also says what percent its value is of these columns' sum (their keys), in its foot. */
  percentOf?: string[];
  /** What that sum is called in the foot ("plants used"): "0.00% of plants used". */
  percentLabel?: string;
}


/** One way to group a chart: what its switch button says, what it groups by, and what the chart is then called. */
export interface KpiView {
  label: string;
  groupBy: string;
  groupPart: GroupPart;
  title?: string;
  /** Drawn as a timeline (every day, the empty ones left empty) or not; unsaid: as the chart is. */
  timeline?: boolean;
  /** A timeline of only the days there are, in date order (no empty days between). */
  daysOnly?: boolean;
  /** Drawn as this kind of chart (a Pie | Column switch has one view of each); unsaid: as the chart is. */
  visual?: KpiVisual;
}

export interface SummaryMeasure {
  column: string;
  aggregate: KpiAggregate;
  label?: string;
  /**
   * A `list` of days drawn as a mini bar graph as well: the column (a number) added up for each of the list's values.
   * The list's text stays what the cell is (a file or an export reads it).
   */
  spark?: string;
}

/** A table of the rows grouped: one line per Zone (or month…), a column per measure, totals under. */
export interface SummaryTable {
  id: string;
  title: string;
  groupBy: string;
  groupPart: GroupPart;
  /** A second column its rows are grouped by inside each of the first's (a day, then each zone number in it). */
  thenBy?: string;
  thenPart?: GroupPart;
  measures: SummaryMeasure[];
}

export interface Dashboard {
  kpis: Kpi[];
  summaries: SummaryTable[];
}

/** The local assistant: a small model on this computer (src-tauri/src/services/assistant.rs). */
export interface AssistantStatus {
  /** This computer has an engine to download. */
  supported: boolean;
  engineReady: boolean;
  modelReady: boolean;
  running: boolean;
  installing: boolean;
  modelName: string;
  /** Bytes still to download. */
  downloadBytes: number;
  /** Bytes the downloaded files take. */
  diskBytes: number;
}

export interface AssistantProgress {
  phase: 'engine' | 'model' | 'check';
  done: number;
  total: number;
}

// ------------------------------------------------------------- the UKMAC server (docs/SERVER.md)

/** The account signed in to the UKMAC server. */
export interface ServerAccount {
  userId: number;
  email: string;
  fullName: string;
  role: 'admin' | 'developer' | 'user';
}

/** Where the sign-in to the UKMAC server stands, and how the last pull went. */
export interface ServerStatus {
  /** The server address last used (kept after sign-out). */
  url: string | null;
  signedIn: boolean;
  account: ServerAccount | null;
  /** UTC, `YYYY-MM-DD HH:MM:SS`. */
  lastPullAt: string | null;
  /** The last pull's problem, in plain words. */
  lastError: string | null;
}

/** What a pull brought from the server into the copy on this computer. */
export interface PullReport {
  macs: number;
  sheets: number;
  rows: number;
  removed: number;
  /** UTC, `YYYY-MM-DD HH:MM:SS`. */
  at: string;
  problems: string[];
}
