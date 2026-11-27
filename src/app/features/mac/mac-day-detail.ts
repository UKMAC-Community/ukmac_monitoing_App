import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import type { SheetWithRows } from '@core/models';
import { Icon } from '@shared/ui/icon';
import { DAY_COLUMNS, dayTables, nearestDays, toneOf, type DayColumn, type DayIndex } from './mac-days-model';

/** How many plots a date names (as chips) before "+N". */
const PLOTS = 6;

const at = (day: string) => new Date(`${day}T00:00:00.000Z`);
const LONG = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const YEAR = new Intl.DateTimeFormat('en-GB', { year: 'numeric', timeZone: 'UTC' });
const SHORT = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

const plural = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

/**
 * The day picked on the MAC dashboard's calendar: each table with rows dated that day, in its colour, its dates that day and the plots
 * (or batches) they date.
 */
@Component({
  selector: 'app-mac-day-detail',
  imports: [Icon, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="head">
      <div class="date">
        <h3>{{ long() }}</h3>
        <span class="year">{{ year() }}</span>
        @if (day() === today()) {
          <span class="badge danger">Today</span>
        }
      </div>
      <p class="sum">{{ summary() || 'Nothing dated this day' }}</p>
    </header>

    @for (table of tables(); track table.sheetId) {
      <section class="t" [style.--tone]="tone(table.sheetId)">
        <a class="t-head" [routerLink]="['/mac', macId(), 'table', table.sheetId]" [title]="'Open ' + table.title">
          <span class="sw" aria-hidden="true"></span>
          <span class="t-title">{{ table.title }}</span>
          <span class="t-sub">
            {{ records(table.count) }}
            @if (table.total) {
              · <b>{{ table.total }}</b>
            }
          </span>
        </a>
        <div class="dates">
          @for (column of isOpen(table.sheetId) ? table.columns : table.columns.slice(0, maxColumns); track column.key) {
            <!-- Opens the table with this date column lit. -->
            <a class="d" [routerLink]="['/mac', macId(), 'table', table.sheetId]" [queryParams]="{ column: column.key }" [title]="tip(table.title, column)">
              <span class="d-top">
                <span class="col">{{ column.name }}</span>
                @if (column.stage) {
                  <span class="stage">{{ column.stage }}</span>
                }
                <span class="n">{{ column.count }}</span>
              </span>
              <span class="plots">
                @for (name of column.names.slice(0, plots); track name) {
                  <span class="plot">{{ name }}</span>
                }
                @if (column.names.length > plots) {
                  <span class="plot more">+{{ column.names.length - plots }}</span>
                }
              </span>
            </a>
          }
          @if (table.columns.length > maxColumns) {
            <button type="button" class="more-dates" [attr.aria-expanded]="isOpen(table.sheetId)" (click)="toggle(table.sheetId)">
              @if (isOpen(table.sheetId)) {
                Fewer dates <app-icon name="chevron-down" class="up" [size]="13" />
              } @else {
                {{ table.columns.length - maxColumns }} more {{ table.columns.length - maxColumns === 1 ? 'date' : 'dates' }} <app-icon name="chevron-down" [size]="13" />
              }
            </button>
          }
        </div>
      </section>
    } @empty {
      <div class="none">
        <app-icon name="calendar" [size]="20" />
        <span>Nothing in the tables is dated this day.</span>
        @if (near(); as n) {
          <span class="jumps">
            @if (n.before) {
              <button type="button" class="jump" (click)="pick.emit(n.before)"><app-icon name="arrow-left" [size]="13" /> {{ short(n.before) }}</button>
            }
            @if (n.after) {
              <button type="button" class="jump" (click)="pick.emit(n.after)">{{ short(n.after) }} <app-icon name="arrow-right" [size]="13" /></button>
            }
          </span>
        }
      </div>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 12px; min-width: 0; container: detail / inline-size; }
    .head { display: flex; flex-direction: column; gap: 2px; }
    .date { display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 8px; }
    .date h3 { margin: 0; font-size: 1rem; font-weight: 600; color: var(--text); }
    .year { font-size: 0.875rem; color: var(--text-muted); }
    .date .badge { align-self: center; }
    .sum { margin: 0; font-size: 0.8125rem; color: var(--text-muted); font-variant-numeric: tabular-nums; }

    .t { display: flex; flex-direction: column; gap: 2px; padding-top: 12px; border-top: var(--hairline) solid var(--border); }
    .t-head { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; column-gap: 8px; row-gap: 1px; margin-bottom: 4px; color: inherit; text-decoration: none; align-self: start; }
    .sw { width: 10px; height: 10px; border-radius: 3px; background: var(--tone); }
    .t-title { font-size: 0.875rem; font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .t-head:hover .t-title { color: var(--accent); }
    .t-sub { grid-column: 2; font-size: 0.75rem; color: var(--text-muted); font-variant-numeric: tabular-nums; }
    .t-sub b { font-weight: 600; color: var(--text); }
    .dates { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .d { display: flex; flex-direction: column; gap: 5px; margin: 0 -8px; padding: 6px 8px; border-radius: var(--radius-sm); color: inherit; text-decoration: none; transition: background-color 0.12s; min-width: 0; }
    .d:hover { background: color-mix(in srgb, var(--text) 6%, transparent); }
    .d-top { display: flex; align-items: baseline; gap: 6px; min-width: 0; font-size: 0.8125rem; }
    .col { flex: none; max-width: 70%; font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .d:hover .col { color: var(--accent); }
    .stage { flex: 1; min-width: 0; font-size: 0.75rem; color: var(--text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .n { margin-left: auto; flex: none; font-size: 0.75rem; font-weight: 600; color: var(--text-muted); font-variant-numeric: tabular-nums; }
    .plots { display: flex; flex-wrap: wrap; gap: 4px; }
    .plot {
      display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 6px;
      border: var(--hairline) solid var(--border); background: var(--surface-solid);
      font-size: 0.6875rem; font-weight: 600; color: var(--text); font-variant-numeric: tabular-nums; white-space: nowrap;
    }
    .plot.more { background: none; border-style: dashed; color: var(--text-muted); }
    .more-dates {
      align-self: flex-start; display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 11px; margin-top: 4px;
      border-radius: 999px; border: var(--hairline) solid var(--border); background: var(--surface-solid);
      font: inherit; font-size: 0.75rem; font-weight: 600; color: var(--accent); cursor: pointer;
    }
    .more-dates:hover { border-color: var(--accent); }
    .more-dates .up { transform: rotate(180deg); }
    .none { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 24px 8px; text-align: center; font-size: 0.875rem; color: var(--text-muted); border-top: var(--hairline) solid var(--border); }
    .jumps { display: inline-flex; flex-wrap: wrap; justify-content: center; gap: 6px; }
    .jump {
      display: inline-flex; align-items: center; gap: 4px; height: 28px; padding: 0 11px; border-radius: 999px;
      border: var(--hairline) solid var(--border); background: var(--surface-solid);
      font: inherit; font-size: 0.8125rem; font-weight: 600; color: var(--accent); cursor: pointer;
    }
    .jump:hover { border-color: var(--accent); }
  `,
})
export class MacDayDetail {
  readonly sheets = input.required<readonly SheetWithRows[]>();
  readonly index = input.required<DayIndex>();
  readonly macId = input.required<number>();
  readonly day = input.required<string>();
  readonly today = input.required<string>();
  /** A day from the "nothing that day" line. */
  readonly pick = output<string>();

  readonly maxColumns = DAY_COLUMNS;
  readonly plots = PLOTS;

  readonly long = computed(() => LONG.format(at(this.day())));
  readonly year = computed(() => YEAR.format(at(this.day())));
  readonly tables = computed(() => dayTables(this.sheets(), this.index(), this.day()));
  private readonly tones = computed(() => new Map(this.sheets().map((sheet) => [sheet.sheetId, toneOf(sheet.templateKey ?? sheet.title)])));
  readonly summary = computed(() => {
    const has = this.index().summary.get(this.day());
    return has ? `${plural(has.records, 'record')} in ${plural(has.tables, 'table')}` : '';
  });
  readonly near = computed(() => nearestDays(this.index(), this.day()));

  /** The tables showing all their dates on the day (another day: each shows a few again). */
  private readonly opened = signal<{ day: string; ids: ReadonlySet<number> }>({ day: '', ids: new Set() });
  isOpen(sheetId: number) {
    const now = this.opened();
    return now.day === this.day() && now.ids.has(sheetId);
  }
  toggle(sheetId: number) {
    const day = this.day();
    const ids = new Set(this.opened().day === day ? this.opened().ids : []);
    if (ids.has(sheetId)) ids.delete(sheetId);
    else ids.add(sheetId);
    this.opened.set({ day, ids });
  }

  tone(sheetId: number) {
    return this.tones().get(sheetId) ?? toneOf('');
  }

  short(day: string) {
    return SHORT.format(at(day));
  }

  records(n: number) {
    return plural(n, 'record');
  }

  /** A date's hover: the table, the column (and its stage), and every plot it dates that day. */
  tip(table: string, column: DayColumn) {
    return `${table} › ${column.name}${column.stage ? ` (${column.stage})` : ''}: ${column.names.join(', ')}`;
  }
}
