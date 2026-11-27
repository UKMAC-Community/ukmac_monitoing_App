import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, signal } from '@angular/core';

import type { SheetWithRows } from '@core/models';
import { todayIso } from '@shared/sheet/columns';
import { Icon } from '@shared/ui/icon';
import { MacDayDetail } from './mac-day-detail';
import { addDays, addMonths, dayIndex, monthDays, shortTitle, toneOf } from './mac-days-model';
import { MacTimeline } from './mac-timeline';

/** How many tables a calendar day's box names before "+N more". */
const EVENTS = 3;

/** Which way the days are seen, kept for next time. */
type View = 'timeline' | 'calendar';
const VIEW_KEY = 'ukmac.mac-days.view';

function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'calendar' ? 'calendar' : 'timeline';
  } catch {
    return 'timeline';
  }
}

const at = (day: string) => new Date(`${day}T00:00:00.000Z`);
const MONTH = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const SHORT = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const MON = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' });
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * Under the dashboard's map: what the tables date each day of the month, seen as a timeline (as Notion's: a bar with its number for
 * each day, a row for each table) or as a calendar (each day's box naming its tables); under the timeline, or beside the calendar,
 * the day picked: each table's dates that day and the plots (or batches) they date.
 */
@Component({
  selector: 'app-mac-days',
  imports: [Icon, MacDayDetail, MacTimeline],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card box" aria-labelledby="days-month">
      <header class="head">
        <h2 class="card-title month" id="days-month"><app-icon name="calendar" [size]="16" /> {{ monthTitle() }}</h2>
        <span class="grow"></span>
        <div class="seg" role="group" aria-label="See the days as">
          <button type="button" class="seg-btn" [class.is-on]="view() === 'timeline'" [attr.aria-pressed]="view() === 'timeline'" (click)="setView('timeline')">
            <app-icon name="chart-column" [size]="14" /> Timeline
          </button>
          <button type="button" class="seg-btn" [class.is-on]="view() === 'calendar'" [attr.aria-pressed]="view() === 'calendar'" (click)="setView('calendar')">
            <app-icon name="grid" [size]="14" /> Calendar
          </button>
        </div>
        <div class="nav" role="group" aria-label="Move the month">
          <button type="button" class="nav-btn" title="The month before" aria-label="The month before" (click)="shift(-1)"><app-icon name="chevron-left" [size]="15" /></button>
          <button type="button" class="nav-btn today-btn" (click)="pick(today)">Today</button>
          <button type="button" class="nav-btn" title="The month after" aria-label="The month after" (click)="shift(1)"><app-icon name="chevron-right" [size]="15" /></button>
        </div>
      </header>

      @if (view() === 'timeline') {
        <app-mac-timeline [sheets]="sheets()" [index]="index()" [month]="month()" [picked]="picked()" [today]="today" (pick)="pick($event)" />
      } @else {
        <div class="layout">
          <div class="cal">
            <div class="weekdays" aria-hidden="true">
              @for (name of weekdays; track name) {
                <span>{{ name }}</span>
              }
            </div>
            <!-- The month in whole weeks; a day's box names its tables. ← → ↑ ↓ move the day picked. -->
            <div class="grid" role="group" [attr.aria-label]="monthTitle()" (keydown)="key($event)">
              @for (day of cells(); track day.iso) {
                <button
                  type="button"
                  class="cell"
                  [class.is-out]="day.out"
                  [class.is-today]="day.today"
                  [class.is-picked]="day.picked"
                  [attr.aria-pressed]="day.picked"
                  [attr.aria-label]="day.title"
                  [title]="day.title"
                  [attr.data-day]="day.iso"
                  [attr.tabindex]="day.picked ? 0 : -1"
                  (click)="pick(day.iso)"
                >
                  <span class="num">{{ day.label }}</span>
                  @for (event of day.events; track event.sheetId) {
                    <span class="ev" [style.--tone]="event.tone">
                      <span class="ev-name">{{ event.short }}</span>
                      <span class="ev-n">{{ event.records }}</span>
                    </span>
                  }
                  @if (day.more) {
                    <span class="ev-more">+{{ day.more }} more</span>
                  }
                </button>
              }
            </div>
          </div>
          <!-- The day picked, beside the calendar. -->
          <aside class="side" aria-live="polite">
            <app-mac-day-detail class="side-in" [sheets]="sheets()" [index]="index()" [macId]="macId()" [day]="picked()" [today]="today" (pick)="pick($event)" />
          </aside>
        </div>
      }
    </section>
  `,
  styles: `
    :host { display: block; }
    .box { padding: 16px 18px 18px; display: flex; flex-direction: column; gap: 14px; container: days / inline-size; }
    .head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px; }
    .grow { flex: 1; }
    .month { display: inline-flex; align-items: center; gap: 8px; }
    .month app-icon { color: var(--accent); }

    /* Timeline | Calendar, and ‹ Today ›: rounded controls, as the map's buttons. */
    .seg, .nav { display: inline-flex; align-items: center; height: 32px; padding: 2px; border-radius: 999px; border: var(--hairline) solid var(--border); background: var(--surface-solid); }
    .seg-btn, .nav-btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 26px; min-width: 28px; padding: 0 6px; border: 0; border-radius: 999px;
      background: none; font: inherit; font-size: 0.8125rem; font-weight: 600; color: var(--text-muted); cursor: pointer; transition: background-color 0.15s, color 0.15s;
    }
    .seg-btn { padding: 0 11px; }
    .seg-btn:hover, .nav-btn:hover { background: var(--fill); color: var(--text); }
    .seg-btn.is-on { background: var(--text); color: var(--surface-solid); }
    .today-btn { padding: 0 12px; color: var(--text); }

    /* The calendar on the left, the day picked on the right (a narrow card puts the day under it: at the end of these styles). */
    .layout { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 16px; align-items: stretch; }
    .cal { min-width: 0; container: cal / inline-size; }
    .weekdays { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); padding-bottom: 6px; }
    .weekdays span { padding: 0 8px; font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-muted); }
    .grid {
      display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: var(--hairline);
      border: var(--hairline) solid var(--border); border-radius: var(--radius); overflow: hidden; background: var(--border);
    }
    .cell {
      position: relative; display: flex; flex-direction: column; align-items: stretch; gap: 3px; min-width: 0; min-height: 96px; padding: 6px;
      border: 0; background: var(--surface-solid); font: inherit; text-align: left; color: var(--text); cursor: pointer; transition: background-color 0.12s;
    }
    .cell:hover { background: color-mix(in srgb, var(--accent) 5%, var(--surface-solid)); }
    .cell:focus-visible { outline: none; box-shadow: inset 0 0 0 2px var(--accent); }
    .cell.is-out { background: color-mix(in srgb, var(--fill) 55%, var(--surface-solid)); }
    .cell.is-out .num, .cell.is-out .ev, .cell.is-out .ev-more { opacity: 0.45; }
    .cell.is-picked { background: color-mix(in srgb, var(--accent) 7%, var(--surface-solid)); box-shadow: inset 0 0 0 2px var(--accent); }
    .num {
      align-self: flex-start; display: inline-flex; align-items: center; justify-content: center; min-width: 24px; height: 24px; padding: 0 6px; margin-bottom: 2px;
      border-radius: 999px; font-size: 0.8125rem; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap;
    }
    .cell.is-picked .num { color: var(--accent); }
    .cell.is-today .num { background: var(--danger); color: #fff; }
    .ev {
      display: flex; align-items: center; gap: 5px; height: 20px; min-width: 0; padding: 0 6px 0 5px; border-radius: 5px;
      background: color-mix(in srgb, var(--tone) 13%, var(--surface-solid)); font-size: 0.6875rem; font-weight: 600;
      color: color-mix(in srgb, var(--tone) 70%, var(--text));
    }
    .ev::before { content: ''; flex: none; width: 3px; height: 11px; border-radius: 2px; background: var(--tone); }
    .ev-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ev-n { flex: none; font-variant-numeric: tabular-nums; }
    .ev-more { padding-left: 6px; font-size: 0.6875rem; font-weight: 600; color: var(--text-muted); }
    .side { position: relative; min-width: 0; min-height: 0; border-radius: var(--radius); background: var(--fill); }
    .side-in { position: absolute; inset: 0; overflow-y: auto; padding: 14px 14px 16px; }

    /* Last, so they win: a narrow card puts the day picked under the calendar; narrow boxes name a table without its count. */
    @container days (max-width: 980px) {
      .layout { grid-template-columns: minmax(0, 1fr); }
      .side-in { position: static; }
    }
    @container cal (max-width: 620px) {
      .ev-n { display: none; }
      .cell { padding: 5px 4px; }
    }
  `,
})
export class MacDays {
  readonly sheets = input.required<readonly SheetWithRows[]>();
  readonly macId = input.required<number>();
  readonly weekdays = WEEKDAYS;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly today = todayIso();
  /** The month shown ("2026-11") and the day picked, the same in both views. */
  readonly month = signal(this.today.slice(0, 7));
  readonly picked = signal(this.today);
  readonly view = signal<View>(savedView());

  /** Every day the tables date something: read once, a click only looks it up. */
  readonly index = computed(() => dayIndex(this.sheets()));

  readonly monthTitle = computed(() => MONTH.format(at(`${this.month()}-01`)));
  readonly cells = computed(() => {
    const { byTable, summary } = this.index();
    const month = this.month();
    const picked = this.picked();
    return monthDays(month).map((iso) => {
      const counts = byTable.get(iso) ?? [];
      const has = summary.get(iso);
      // A day of the month before or after: its 1st says which month it is.
      const out = !iso.startsWith(month);
      const shown = counts.length > EVENTS ? counts.slice(0, EVENTS - 1) : counts;
      return {
        iso,
        out,
        label: out && iso.endsWith('-01') ? `1 ${MON.format(at(iso))}` : String(Number(iso.slice(8))),
        today: iso === this.today,
        picked: iso === picked,
        events: shown.map((count) => ({ ...count, short: shortTitle(count.title), tone: toneOf(count.kind) })),
        more: counts.length - shown.length,
        title: `${SHORT.format(at(iso))}${has ? `: ${counts.map((count) => `${count.title} ${count.records}`).join(', ')}` : ' · nothing dated'}`,
      };
    });
  });

  setView(view: View) {
    this.view.set(view);
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      /* kept for this run only */
    }
  }

  /** A day picked: a day of the month before or after brings its month. */
  pick(day: string) {
    this.picked.set(day);
    this.month.set(day.slice(0, 7));
  }

  /** A month on or back: the same day of it is picked (the last, where it is shorter). */
  shift(n: number) {
    const month = addMonths(this.month(), n);
    const last = Number(addDays(`${addMonths(month, 1)}-01`, -1).slice(8));
    const day = Math.min(Number(this.picked().slice(8)), last);
    this.month.set(month);
    this.picked.set(`${month}-${String(day).padStart(2, '0')}`);
  }

  /** ← → a day, ↑ ↓ a week; the month follows. */
  key(event: KeyboardEvent) {
    const step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[event.key];
    if (!step) return;
    event.preventDefault();
    const day = addDays(this.picked(), step);
    this.pick(day);
    queueMicrotask(() => this.host.nativeElement.querySelector<HTMLElement>(`.cell[data-day="${day}"]`)?.focus());
  }
}
