import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';

import type { Row, SheetWithRows } from '@core/models';
import { formatFormulaValue, isFormulaError } from '@shared/formula/evaluate-formula';
import { WorkbookFormulas } from '@shared/formula/sheet-formulas';
import { type ZoneCell, usageWord } from '@shared/map/zone-layout';
import { displayCell, formatDate, isIsoDate, todayIso } from '@shared/sheet/columns';
import { Icon } from '@shared/ui/icon';

export type JourneyKind = 'planting' | 'progress' | 'soil' | 'irrigation' | 'fertigation' | 'pruning' | 'pesticides' | 'harvest';

/** One table of the Planting group (and the Planting Date table), and how a plot's rows are found in it. */
interface Source {
  kind: JourneyKind;
  template: string;
  label: string;
  icon: string;
  /** The columns that name the plot (the first the table has). */
  plot: string[];
  /** The column that dates a row. */
  date: string[];
}

/** In the order a plot lives them: planted, grown (records, soil, water, feed, pruning, spray), harvested. */
export const JOURNEY_SOURCES: readonly Source[] = [
  { kind: 'planting', template: 'planting-date', label: 'Planting Date', icon: 'calendar', plot: ['Zone', 'Zone plot', 'Plot'], date: ['Planting date', 'Date'] },
  { kind: 'progress', template: 'zone-records', label: 'Plant Progress', icon: 'sprout', plot: ['Zone plot'], date: ['Record date'] },
  { kind: 'soil', template: 'soil-preparation', label: 'Soil Preparation', icon: 'shovel', plot: ['Zone', 'Zone plot', 'Plot'], date: ['Date'] },
  { kind: 'irrigation', template: 'irrigation', label: 'Irrigation', icon: 'droplets', plot: ['Zone', 'Zone plot', 'Plot'], date: ['Date'] },
  { kind: 'fertigation', template: 'fertigation', label: 'Fertigation', icon: 'flask', plot: ['Zone', 'Zone plot', 'Plot'], date: ['Date'] },
  { kind: 'pruning', template: 'pruning', label: 'Pruning', icon: 'scissors', plot: ['Zone', 'Zone plot', 'Plot'], date: ['Date'] },
  { kind: 'pesticides', template: 'pesticides', label: 'Pesticides', icon: 'spray', plot: ['Zone', 'Zone plot', 'Plot'], date: ['Date'] },
  { kind: 'harvest', template: 'harvest', label: 'Harvest', icon: 'wheat', plot: ['Zone plot'], date: ['Date harvest'] },
];

/** The columns a record doesn't need to repeat: which plot it is, and its own number. */
const LEFT_OUT = new Set(['id', 'zone', 'zone plot', 'plot', 'zone number']);

export interface JourneyEvent {
  kind: JourneyKind;
  label: string;
  icon: string;
  /** ISO date, or '' for a row with none. */
  date: string;
  /** What the row says: each column's name and value. */
  facts: { name: string; value: string }[];
}

export interface Journey {
  events: JourneyEvent[];
  /** How many rows each table has for the plot (every table of the group, even with none). */
  counts: { kind: JourneyKind; label: string; icon: string; count: number }[];
  /** The plot's day of planting, of its first and last harvest, and what has come of it. */
  planted: string;
  firstHarvest: string;
  lastHarvest: string;
  plants: string;
  yield: number;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Everything the MAC's tables say of one plot, from planting to harvest: the planting date, each plant record, the
 * soil, irrigation, fertigation, pruning and pesticide rows, and each harvest, dated and in the order they happened.
 */
export function buildJourney(plot: string, sheets: readonly SheetWithRows[]): Journey {
  const formulas = new WorkbookFormulas([...sheets], todayIso());
  const events: JourneyEvent[] = [];
  const counts: Journey['counts'] = [];
  let yieldTotal = 0;
  for (const source of JOURNEY_SOURCES) {
    const sheet = sheets.find((item) => item.templateKey === source.template);
    let count = 0;
    if (sheet && plot) {
      const find = (names: string[]) => names.map((name) => sheet.columns.find((column) => column.name.toLowerCase() === name.toLowerCase())).find(Boolean);
      const plotColumn = find(source.plot);
      const dateColumn = find(source.date);
      if (plotColumn) {
        for (const row of sheet.rows) {
          if (!same(String(row.data[plotColumn.key] ?? ''), plot)) continue;
          count += 1;
          const rawDate = dateColumn ? String(row.data[dateColumn.key] ?? '') : '';
          const facts: JourneyEvent['facts'] = [];
          for (const column of sheet.columns) {
            if (column === plotColumn || column === dateColumn || LEFT_OUT.has(column.name.toLowerCase())) continue;
            const value = factOf(formulas, sheet, row, column);
            // A harvest always says both its ripe and its unripe yield: "null" for the one it didn't pick.
            const name = column.name.toLowerCase();
            if (value) facts.push({ name: column.name, value });
            else if (source.kind === 'harvest' && (name === 'ripe yield' || name === 'unripe yield')) facts.push({ name: column.name, value: 'null' });
            if (source.kind === 'harvest' && column.name.toLowerCase() === 'harvest yield') yieldTotal += Number(String(row.data[column.key] ?? '').replace(/,/g, '')) || 0;
          }
          events.push({ kind: source.kind, label: source.label, icon: source.icon, date: isIsoDate(rawDate.slice(0, 10)) ? rawDate.slice(0, 10) : '', facts });
        }
      }
    }
    counts.push({ kind: source.kind, label: source.label, icon: source.icon, count });
  }
  // As they happened: dated rows by date (a table's own order kept within a day), the undated last.
  const order = new Map(JOURNEY_SOURCES.map((source, index) => [source.kind, index]));
  events.sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || (order.get(a.kind) ?? 0) - (order.get(b.kind) ?? 0));
  const dated = (kind: JourneyKind) => events.filter((event) => event.kind === kind && event.date).map((event) => event.date);
  const planting = dated('planting');
  const progress = dated('progress');
  const harvests = dated('harvest');
  const latest = events.filter((event) => event.kind === 'progress' && event.date).at(-1);
  return {
    events,
    counts,
    planted: planting[0] ?? progress[0] ?? '',
    firstHarvest: harvests[0] ?? '',
    lastHarvest: harvests.at(-1) ?? '',
    plants: latest?.facts.find((fact) => fact.name.toLowerCase() === 'plant count')?.value ?? '',
    yield: yieldTotal,
  };
}

function factOf(formulas: WorkbookFormulas, sheet: SheetWithRows, row: Row, column: SheetWithRows['columns'][number]): string {
  if (column.type === 'formula') {
    const value = formulas.value(sheet, row, column);
    if (isFormulaError(value)) return '';
    if (typeof value === 'number') return String(Number(value.toFixed(3)));
    const text = formatFormulaValue(value);
    return isIsoDate(text) ? formatDate(text) : text;
  }
  return displayCell(column, String(row.data[column.key] ?? ''));
}

/** One day of a plot's story: what happened that day, by type (each type once, with every row it has that day). '' is the rows with no date. */
export interface JourneyDay {
  date: string;
  types: { kind: JourneyKind; label: string; icon: string; rows: JourneyEvent['facts'][] }[];
}

/**
 * The timeline a day at a time: each date once, and under it every type recorded that day (in the order a plot lives them, a type's
 * rows of the day together). Only one type (its chip), or only one day (the Day box; '' for the rows with no date), when picked.
 */
export function journeyDays(events: readonly JourneyEvent[], kind: JourneyKind | null = null, day: string | null = null): JourneyDay[] {
  const days: JourneyDay[] = [];
  for (const event of events) {
    if ((kind && event.kind !== kind) || (day !== null && event.date !== day)) continue;
    let group = days.find((item) => item.date === event.date);
    if (!group) days.push((group = { date: event.date, types: [] }));
    let type = group.types.find((item) => item.kind === event.kind);
    if (!type) group.types.push((type = { kind: event.kind, label: event.label, icon: event.icon, rows: [] }));
    type.rows.push(event.facts);
  }
  return days;
}

/** The days the Day box offers: each date with something recorded on it, in order, and how many rows it has ('' last, for the undated). */
export function journeyDates(events: readonly JourneyEvent[]): { date: string; count: number }[] {
  const dates: { date: string; count: number }[] = [];
  for (const event of events) {
    const item = dates.find((entry) => entry.date === event.date);
    if (item) item.count += 1;
    else dates.push({ date: event.date, count: 1 });
  }
  return dates;
}

/** Which part of a plot's story a table is (by its template): 'harvest' for the Harvest table; the Zone Map's Show list uses it. */
export function journeyKindOf(templateKey: string | null | undefined): JourneyKind | null {
  return JOURNEY_SOURCES.find((source) => source.template === templateKey)?.kind ?? null;
}

/**
 * A plot's whole story, from planting to harvest: the planting date, every plant record, soil, irrigation, fertigation,
 * pruning, pesticide and harvest row, a day at a time (each date once, its types under it), newest last; one day or one type when picked. Shown down the big map's right side (the dashboard
 * map's card opens it) and, `compact`, in the Zone Map's side panel.
 */
@Component({
  selector: 'app-journey-view',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="view" [class.compact]="compact()">
      <div class="stats">
        <div class="stat"><span>Planted</span><strong>{{ formatDay(journey().planted) }}</strong></div>
        <div class="stat"><span>Plants now</span><strong>{{ journey().plants || '—' }}</strong></div>
        <div class="stat"><span>First harvest</span><strong>{{ formatDay(journey().firstHarvest) }}</strong></div>
        <div class="stat"><span>Last harvest</span><strong>{{ formatDay(journey().lastHarvest) }}</strong></div>
        <div class="stat"><span>Harvest yield</span><strong>{{ journey().yield ? total(journey().yield) : '—' }}</strong></div>
      </div>
      <div class="filters" role="group" aria-label="Show">
        <!-- One day: only what happened on it (by type). The chips then count that day's rows. -->
        <select class="input-field is-sm day-pick" aria-label="Day" title="Show what happened on one day" (change)="pickDay($any($event.target).value)">
          <option value="all" [selected]="day() === null">All days</option>
          @for (item of dates(); track item.date) {
            <option [value]="item.date || 'none'" [selected]="day() === item.date">{{ item.date ? formatDay(item.date) : 'No date' }} · {{ item.count }}</option>
          }
        </select>
        <button type="button" class="chip" [class.active]="kind() === null" (click)="kind.set(null)">All <small>{{ dayEvents().length }}</small></button>
        @for (item of counts(); track item.kind) {
          <button type="button" class="chip" [class.active]="kind() === item.kind" [class.is-empty]="!item.count" [attr.data-kind]="item.kind" (click)="kind.set(kind() === item.kind ? null : item.kind)">
            <app-icon [name]="item.icon" [size]="13" /> {{ item.label }} <small>{{ item.count }}</small>
          </button>
        }
      </div>
      @if (days().length) {
        <ol class="timeline">
          @for (group of days(); track group.date) {
            @for (type of group.types; track type.kind; let first = $first) {
              <li class="event" [class.day-start]="first" [attr.data-kind]="type.kind">
                @if (first) {
                  <time class="when">{{ group.date ? formatDay(group.date) : 'No date' }}</time>
                }
                <span class="mark"><app-icon [name]="type.icon" [size]="compact() ? 12 : 14" /></span>
                <div class="what">
                  <strong>{{ type.label }}</strong>
                  @if (type.rows.length > 1) {
                    <small class="times">{{ type.rows.length }} rows</small>
                  }
                  @for (facts of type.rows; track $index) {
                    @if (facts.length) {
                      <dl class="facts">
                        @for (fact of facts; track fact.name) {
                          <div><dt>{{ fact.name }}</dt><dd>{{ fact.value }}</dd></div>
                        }
                      </dl>
                    }
                  }
                </div>
              </li>
            }
          }
        </ol>
      } @else {
        <p class="none">{{ emptyText() }}</p>
      }
    </div>
  `,
  styles: `
    :host { display: block; }
    /* Two by two, the last (the yield) across both. */
    .stats { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; margin-bottom: 18px; }
    .stat:last-child:nth-child(odd) { grid-column: 1 / -1; }
    .stat { display: flex; flex-direction: column; gap: 4px; padding: 14px 16px; border: var(--hairline) solid var(--border); border-radius: var(--radius-md, 12px); background: var(--surface-solid); }
    .stat span { font-size: 0.8125rem; color: var(--text-muted); }
    .stat strong { font-size: 1.25rem; font-weight: 600; font-variant-numeric: tabular-nums; }
    .filters { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 20px; }
    .filters .day-pick { width: auto; max-width: 100%; }
    .filters .chip { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: 0.8125rem; }
    .filters .chip small { color: var(--text-muted); font-variant-numeric: tabular-nums; }
    .filters .chip.is-empty:not(.active) { opacity: 0.55; }
    .timeline { list-style: none; margin: 0; padding: 0; position: relative; }
    /* The line the events hang on, through the middle of their marks (112px of dates, a 16px gap, half the 34px mark). */
    .timeline::before { content: ''; position: absolute; top: 8px; bottom: 8px; left: 144px; width: 2px; background: var(--border); }
    .event { display: grid; grid-template-columns: 112px 34px 1fr; column-gap: 16px; align-items: start; padding: 8px 0; }
    /* A day's date once, over its first type; the day's other types close under it, a gap before the next day. */
    .event:not(.day-start) { padding-top: 2px; }
    .event.day-start:not(:first-child) { margin-top: 10px; }
    .when { grid-column: 1; padding-top: 6px; text-align: right; font-size: 0.875rem; font-weight: 600; color: var(--text); font-variant-numeric: tabular-nums; }
    .mark { grid-column: 2; position: relative; z-index: 1; display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; border-radius: 50%; background: var(--c, #6e6e73); color: #fff; box-shadow: 0 0 0 4px var(--surface-solid, #fff); }
    .what { grid-column: 3; padding: 10px 14px; border: var(--hairline) solid var(--border); border-radius: var(--radius-md, 12px); background: var(--surface-solid); min-width: 0; }
    .what > strong { font-size: 0.9375rem; }
    .times { margin-left: 6px; font-size: 0.75rem; color: var(--text-muted); }
    /* A type's rows of the same day in one card, a line between them. */
    .facts + .facts { margin-top: 8px; padding-top: 8px; border-top: var(--hairline) solid var(--border); }
    .facts { display: flex; flex-wrap: wrap; gap: 6px 22px; margin: 6px 0 0; }
    .facts div { display: flex; flex-direction: column; min-width: 0; }
    .facts dt { font-size: 0.6875rem; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.04em; text-align: left; }
    .facts dd { margin: 0; font-size: 0.875rem; font-weight: 400; text-align: left; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
    .none { padding: 48px 0; text-align: center; color: var(--text-muted); }
    [data-kind='planting'] { --c: #7c5cd6; }
    [data-kind='progress'] { --c: #2f9e77; }
    [data-kind='soil'] { --c: #a0703c; }
    [data-kind='irrigation'] { --c: #2b7fd6; }
    [data-kind='fertigation'] { --c: #12a3a3; }
    [data-kind='pruning'] { --c: #7a8f2c; }
    [data-kind='pesticides'] { --c: #d9732b; }
    [data-kind='harvest'] { --c: #d64545; }
    .chip[data-kind] app-icon { color: var(--c); }
    .chip[data-kind].active app-icon { color: inherit; }
    /* In a side panel: the dates over their cards, the line close to the left. */
    .compact .stats { grid-template-columns: repeat(2, 1fr); gap: 8px; margin-bottom: 12px; }
    .compact .stat { padding: 8px 10px; gap: 2px; }
    .compact .stat span { font-size: 0.6875rem; }
    .compact .stat strong { font-size: 0.9375rem; }
    .compact .filters { gap: 6px; margin-bottom: 14px; }
    .compact .filters .chip { font-size: 0.75rem; padding: 3px 8px; }
    .compact .timeline::before { left: 12px; }
    .compact .event { grid-template-columns: 26px 1fr; column-gap: 10px; padding: 5px 0; }
    .compact .when { grid-column: 2; text-align: left; padding: 0; font-size: 0.8125rem; }
    .compact .event:not(.day-start) { padding-top: 1px; }
    .compact .event.day-start:not(:first-child) { margin-top: 8px; }
    .compact .mark { grid-column: 1; grid-row: 1 / span 2; width: 26px; height: 26px; box-shadow: 0 0 0 3px var(--surface-solid, #fff); }
    .compact .what { grid-column: 2; padding: 7px 10px; border-radius: 10px; }
    .compact .what > strong { font-size: 0.8125rem; }
    .compact .facts { gap: 4px 14px; margin-top: 4px; }
    .compact .facts dt { font-size: 0.625rem; }
    .compact .facts dd { font-size: 0.8125rem; }
    .compact .none { padding: 20px 0; font-size: 0.8125rem; }
    @media (max-width: 700px) {
      .timeline::before { left: 16px; }
      .event { grid-template-columns: 34px 1fr; }
      .when { grid-column: 2; text-align: left; padding: 0; }
      .mark { grid-column: 1; grid-row: 1 / span 2; }
      .what { grid-column: 2; }
    }
  `,
})
export class JourneyView {
  readonly cell = input<ZoneCell | null>(null);
  readonly sheets = input.required<readonly SheetWithRows[]>();
  /** For a side panel: smaller, its dates over their cards. */
  readonly compact = input(false);
  /** Scroll to the first row of this part of the story (the table the map is showing), when a plot opens. */
  readonly scrollTo = input<JourneyKind | null>(null);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** One table's rows only (from its chip), or all of them. */
  readonly kind = signal<JourneyKind | null>(null);
  /** One day only (from the Day box; '' for the rows with no date), or every day. */
  readonly day = signal<string | null>(null);

  constructor() {
    // Another plot opened: all its rows again.
    effect(() => {
      this.cell();
      untracked(() => {
        this.kind.set(null);
        this.day.set(null);
      });
    });
    // A plot opened while the map shows a table: its panel scrolls to that table's rows (once drawn).
    effect(() => {
      const kind = this.scrollTo();
      this.cell();
      if (!kind) return;
      setTimeout(() => {
        const row = this.host.nativeElement.querySelector(`li.event[data-kind="${kind}"]`);
        row?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }, 60);
    });
  }

  readonly journey = computed(() => buildJourney(this.cell()?.plot ?? '', this.sheets()));
  readonly dates = computed(() => journeyDates(this.journey().events));
  /** The picked day's rows (every row when none is picked): what the chips count. */
  readonly dayEvents = computed(() => {
    const day = this.day();
    return day === null ? this.journey().events : this.journey().events.filter((event) => event.date === day);
  });
  readonly counts = computed(() => this.journey().counts.map((item) => ({ ...item, count: this.dayEvents().filter((event) => event.kind === item.kind).length })));
  readonly days = computed(() => journeyDays(this.journey().events, this.kind(), this.day()));
  readonly emptyText = computed(() => {
    const kind = this.kind();
    const day = this.day();
    if (kind === null && day === null) return 'Nothing is recorded for this plot yet.';
    const label = this.journey().counts.find((item) => item.kind === kind)?.label ?? '';
    const when = day === null ? ' for this plot yet.' : day ? ' on ' + formatDate(day) + '.' : ' with no date.';
    return (kind ? 'No ' + label + ' rows' : 'Nothing recorded') + when;
  });

  pickDay(value: string) {
    this.day.set(value === 'all' ? null : value === 'none' ? '' : value);
  }

  formatDay(iso: string) {
    return iso ? formatDate(iso) : '—';
  }

  total(value: number) {
    return Number(value.toFixed(2)).toLocaleString('en-US');
  }
}

/** How wide the story is down the map's right side (px; the map keeps its buttons and the picked plot clear of it), and on the big map. */
export const JOURNEY_WIDTH = 440;
export const JOURNEY_WIDE = 520;

/** The plot's whole story in a white panel down the right side of the map it was picked on (its card's ⤢ opens it); wider on the big map. */
@Component({
  selector: 'app-plot-journey',
  imports: [JourneyView, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'open() && closed.emit()', '[style.width]': "'min(' + (big() ? wide : width) + 'px, 100%)'" },
  template: `
    @if (open() && cell()) {
      <aside class="panel" [class.big]="big()" role="dialog" aria-label="From planting to harvest">
        <header class="head">
          <div>
            <h2>{{ cell()?.plot || cell()?.label }}</h2>
            <p>{{ subtitle() }}</p>
          </div>
          <div class="head-tools">
            @if (fillable()) {
              <button
                type="button"
                class="close"
                [attr.aria-label]="full() ? 'Back to the dashboard' : 'Fill the page with the map and this story'"
                [title]="full() ? 'Back to the dashboard' : 'Fill the page with the map and this story'"
                (click)="fullChange.emit(!full())"
              ><app-icon [name]="full() ? 'shrink' : 'expand'" [size]="14" /></button>
            }
            <button type="button" class="close" aria-label="Close" title="Close" (click)="closed.emit()"><app-icon name="x" [size]="14" /></button>
          </div>
        </header>
        <div class="body">
          <app-journey-view [cell]="cell()" [sheets]="sheets()" [compact]="!big()" />
        </div>
      </aside>
    }
  `,
  styles: `
    :host { position: absolute; top: 0; right: 0; bottom: 0; z-index: 8; display: block; pointer-events: none; }
    .panel { height: 100%; display: flex; flex-direction: column; pointer-events: auto; background: var(--surface-solid, #fff); border-left: var(--hairline, 1px) solid var(--border, #e5e5ea); box-shadow: -12px 0 28px rgba(15, 23, 42, 0.18); animation: journey-in 0.26s cubic-bezier(0.32, 0.72, 0, 1); }
    .head { flex: none; display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 16px 16px 12px 20px; border-bottom: var(--hairline, 1px) solid var(--border, #e5e5ea); }
    h2 { margin: 0; font-size: 1.125rem; font-weight: 650; }
    .big .head { padding: 20px 20px 14px 24px; }
    .big h2 { font-size: 1.375rem; }
    p { margin: 2px 0 0; font-size: 0.8125rem; color: var(--text-muted); }
    .head-tools { flex: none; display: flex; gap: 8px; }
    .close { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%; background: var(--surface-hover, #f2f2f4); color: var(--text-muted); cursor: pointer; }
    .close:hover { color: var(--text); }
    .body { flex: 1; min-height: 0; overflow-y: auto; padding: 16px 18px 20px; }
    .big .body { padding: 20px 24px 24px; }
    @keyframes journey-in { from { opacity: 0.4; transform: translateX(32px); } to { opacity: 1; transform: none; } }
    @media (prefers-reduced-motion: reduce) { .panel { animation: none; } }
  `,
})
export class PlotJourney {
  readonly width = JOURNEY_WIDTH;
  readonly wide = JOURNEY_WIDE;
  readonly open = input(false);
  /** On the map opened big (or filling the page): wider, the dates down the left of the timeline. */
  readonly big = input(false);
  /** Its ⤢ beside the close fills the page with the map and the story (`full`), and its other way back. */
  readonly fillable = input(false);
  readonly full = input(false);
  readonly fullChange = output<boolean>();
  readonly cell = input<ZoneCell | null>(null);
  readonly sheets = input.required<readonly SheetWithRows[]>();
  readonly closed = output<void>();

  readonly subtitle = computed(() => {
    const cell = this.cell();
    if (!cell) return '';
    const place = cell.section !== null ? `Zone ${cell.zone} · ${cell.section}` : cell.zone;
    return [place, usageWord(cell), 'From planting to harvest'].filter(Boolean).join(' · ');
  });
}
