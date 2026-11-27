import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, computed, inject, input, output, signal, viewChild } from '@angular/core';

import type { SheetWithRows } from '@core/models';
import { Icon } from '@shared/ui/icon';
import { addDays, addMonths, monthDays, monthStats, monthTables, type DayIndex } from './mac-days-model';

/** How the month's records are drawn: a column of dots a day, a wave a table, or a bar a day. Kept for next time. */
type Kind = 'dots' | 'waves' | 'bars';
const KIND_KEY = 'ukmac.mac-days.chart';
const KINDS: { kind: Kind; icon: string; label: string }[] = [
  { kind: 'dots', icon: 'chart-dot', label: 'Dots: a column of dots a day' },
  { kind: 'waves', icon: 'waves', label: 'Waves: a line for each table' },
  { kind: 'bars', icon: 'chart-column', label: 'Bars: a bar a day' },
];

function savedKind(): Kind {
  try {
    const kind = localStorage.getItem(KIND_KEY);
    return kind === 'waves' || kind === 'bars' ? kind : 'dots';
  } catch {
    return 'dots';
  }
}

/** Room in the drawing (px): over it for the Today marker, under it for the days, left of the waves for the tables' names. */
const TOP = 34;
const BOTTOM = 24;
const NAMES = 116;
const HEIGHT = 196;
const ROW = 46;
/** How high a wave rises in its row (px): the rest is space to the row over it, so no line crosses into another table's row. */
const WAVE = 30;

const at = (day: string) => new Date(`${day}T00:00:00.000Z`);
const LONG_MONTH = new Intl.DateTimeFormat('en-GB', { month: 'long', timeZone: 'UTC' });
const SHORT_MONTH = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' });
const SHORT = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const WEEKDAY_DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });

const plural = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const round = (n: number) => Math.round(n * 10) / 10;

/** A smooth line through the points (Catmull-Rom as curves), kept between `ceiling` and `floor` (the curves overshoot otherwise). */
function smooth(points: readonly (readonly [number, number])[], floor: number, ceiling = -Infinity): string {
  if (!points.length) return '';
  let path = `M${round(points[0][0])},${round(points[0][1])}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = Math.max(ceiling, Math.min(floor, p1[1] + (p2[1] - p0[1]) / 6));
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = Math.max(ceiling, Math.min(floor, p2[1] - (p3[1] - p1[1]) / 6));
    path += ` C${round(c1x)},${round(c1y)} ${round(c2x)},${round(c2y)} ${round(p2[0])},${round(p2[1])}`;
  }
  return path;
}

/**
 * The MAC dashboard's month as a timeline: on the left the month's records in one number, how it compares with the month before, and
 * its busiest day; on the right the month drawn (dots, waves for each table, or bars), what is dated after today hollow, Today marked.
 * A day clicked is picked (the calendar shows what it holds); a day's hover names what is dated on it.
 */
@Component({
  selector: 'app-mac-timeline',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="tl">
      <!-- The month in numbers. -->
      <div class="sum">
        <span class="eyebrow">Records in {{ monthLong() }}</span>
        <span class="big">{{ stats().total.toLocaleString('en-US') }}</span>
        @if (change(); as c) {
          <span class="delta-line">
            <span class="delta" [class.down]="c.down">{{ c.down ? '↓' : '↑' }} {{ c.pct }}</span>
            <span class="vs">vs {{ c.against }}</span>
          </span>
        }
        @if (stats().ahead) {
          <p class="note">{{ (stats().total - stats().ahead).toLocaleString('en-US') }} up to today, <b>{{ stats().ahead.toLocaleString('en-US') }} more</b> dated after today</p>
        }
        <dl class="stats">
          <div>
            <dt>Busiest day</dt>
            <dd>{{ busiest() }}</dd>
          </div>
          <div>
            <dt>Average a day</dt>
            <dd>{{ average() }}</dd>
          </div>
          <div>
            <dt>Days with records</dt>
            <dd>{{ stats().activeDays }} / {{ stats().days }}</dd>
          </div>
        </dl>
      </div>

      <!-- The month drawn. -->
      <div class="chart">
        <div class="chart-head">
          <span class="legend">
            @switch (kind()) {
              @case ('dots') {
                <span><i class="mk dot"></i>Dated</span><span><i class="mk dot hollow"></i>Ahead</span>
                @if (geo(); as g) {
                  @if (g.unit > 1) {
                    <span>1 dot = {{ g.unit }} records</span>
                  }
                }
              }
              @case ('bars') {
                <span><i class="mk bar"></i>Dated</span><span><i class="mk bar hollow"></i>Ahead</span>
              }
              @case ('waves') {
                <span><i class="mk line"></i>Dated</span><span><i class="mk line dashed"></i>Ahead</span>
              }
            }
          </span>
          <span class="grow"></span>
          <span class="kinds" role="group" aria-label="Draw the month as">
            @for (item of kinds; track item.kind) {
              <button type="button" class="kind" [class.is-on]="kind() === item.kind" [attr.aria-pressed]="kind() === item.kind" [title]="item.label" [attr.aria-label]="item.label" (click)="setKind(item.kind)">
                <app-icon [name]="item.icon" [size]="14" />
              </button>
            }
          </span>
        </div>

        <div class="plot" #plot tabindex="0" role="group" [attr.aria-label]="'Records a day in ' + monthLong() + ': ← and → pick a day'" (keydown)="key($event)">
          @if (geo(); as g) {
            <svg [attr.width]="g.width" [attr.height]="g.height" [attr.viewBox]="'0 0 ' + g.width + ' ' + g.height" aria-hidden="true">
              <!-- The day picked, and each day's place to hover and click. -->
              @if (g.picked; as p) {
                <rect class="band" [attr.x]="p.x" [attr.y]="g.top - 6" [attr.width]="g.slot" [attr.height]="g.base - g.top + 6" rx="4" />
              }

              <!-- Today: a line down the month, behind what is drawn. -->
              @if (g.today; as t) {
                <line class="now" [attr.x1]="t.x" [attr.x2]="t.x" [attr.y1]="12" [attr.y2]="g.base + 3" />
              }

              @if (kind() === 'waves') {
                @for (row of g.rows; track row.sheetId) {
                  <line class="rule" [attr.x1]="g.left" [attr.x2]="g.width - 6" [attr.y1]="row.base" [attr.y2]="row.base" />
                  <path class="wave-fill" [attr.d]="row.fill" />
                  <path class="wave" [attr.d]="row.past" />
                  <path class="wave ahead" [attr.d]="row.ahead" />
                  <text class="row-name" x="0" [attr.y]="row.mid - 1">{{ row.name }}</text>
                  <text class="row-n" x="0" [attr.y]="row.mid + 12">{{ row.count }}</text>
                }
                @if (!g.rows.length) {
                  <text class="empty" [attr.x]="g.left" [attr.y]="g.base - 8">Nothing dated in {{ monthLong() }}</text>
                }
              } @else if (kind() === 'bars') {
                @for (bar of g.bars; track bar.x) {
                  <rect class="bar" [class.ahead]="bar.ahead" [class.picked]="bar.picked" [attr.x]="bar.x" [attr.y]="bar.y" [attr.width]="bar.w" [attr.height]="bar.h" [attr.rx]="bar.r" />
                }
              } @else {
                @for (dot of g.dots; track $index) {
                  <circle class="dot" [class.ahead]="dot.ahead" [class.picked]="dot.picked" [class.none]="dot.none" [attr.cx]="dot.x" [attr.cy]="dot.y" [attr.r]="dot.r" />
                }
              }

              <!-- The busiest day, named over it (left out where Today's marker would cover it). -->
              @if (g.busiest; as b) {
                <line class="lead" [attr.x1]="b.x" [attr.x2]="b.x" [attr.y1]="g.top - 10" [attr.y2]="b.y - 5" />
                <circle class="lead-dot" [attr.cx]="b.labelX" [attr.cy]="g.top - 14" r="2.5" />
                <text class="lead-text" [attr.x]="b.labelX + 6" [attr.y]="g.top - 11">{{ b.text }}</text>
              }

              <!-- The day picked: how many, over it. -->
              @if (g.picked; as p) {
                @if (p.value) {
                  <text class="value" [attr.x]="p.x + g.slot / 2" [attr.y]="p.y - 7" text-anchor="middle">{{ p.value }}</text>
                }
              }

              <!-- Today's name in a dark pill over its line, a ring at its foot. -->
              @if (g.today; as t) {
                <circle class="now-ring" [attr.cx]="t.x" [attr.cy]="g.base + 6" r="3.5" />
                <rect class="pill" [attr.x]="t.pillX" y="2" [attr.width]="t.pillW" height="18" rx="9" />
                <circle class="pill-dot" [attr.cx]="t.pillX + 10" cy="11" r="3" />
                <text class="pill-text" [attr.x]="t.pillX + 18" y="14.5">{{ t.text }}</text>
              }

              <!-- The days under it, every third named. -->
              @for (tick of g.ticks; track tick.x) {
                <text class="tick" [class.is-picked]="tick.picked" [attr.x]="tick.x" [attr.y]="g.height - 6" text-anchor="middle">{{ tick.text }}</text>
              }

              @for (hit of g.hits; track hit.iso) {
                <rect class="hit" [attr.x]="hit.x" [attr.y]="0" [attr.width]="g.slot" [attr.height]="g.base" (click)="pick.emit(hit.iso)">
                  <title>{{ hit.title }}</title>
                </rect>
              }
            </svg>
          }
        </div>
      </div>
    </div>
  `,
  styles: `
    :host { display: block; min-width: 0; container: tl / inline-size; }
    .tl {
      display: grid; grid-template-columns: 196px minmax(0, 1fr); gap: 22px; padding: 18px 18px 14px;
      border: var(--hairline) solid var(--border); border-radius: var(--radius); background: var(--surface-solid);
    }

    /* The month in numbers: a mono label, the number big, the change in a small pill, then three facts. */
    .sum { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; min-width: 0; }
    .eyebrow { font-family: var(--mono); font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-muted); }
    .big { font-size: 3.25rem; font-weight: 300; line-height: 1; letter-spacing: -0.03em; color: var(--text); font-variant-numeric: tabular-nums; }
    .delta-line { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .delta {
      display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 6px;
      background: color-mix(in srgb, var(--success) 14%, transparent); color: var(--success);
      font-family: var(--mono); font-size: 0.6875rem; font-weight: 700; font-variant-numeric: tabular-nums;
    }
    .delta.down { background: color-mix(in srgb, var(--danger) 12%, transparent); color: var(--danger); }
    .vs { font-size: 0.75rem; color: var(--text-muted); }
    .note { margin: 2px 0 0; font-size: 0.75rem; line-height: 1.45; color: var(--text-muted); }
    .note b { font-weight: 600; color: var(--text); }
    .stats { width: 100%; margin: 6px 0 0; }
    .stats div { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; padding: 7px 0; border-top: var(--hairline) solid var(--border); }
    .stats dt { font-size: 0.75rem; color: var(--text-muted); }
    .stats dd { margin: 0; font-family: var(--mono); font-size: 0.75rem; font-weight: 600; color: var(--text); white-space: nowrap; font-variant-numeric: tabular-nums; }

    /* The drawing: a mono legend and the three ways to draw it, then the month. */
    .chart { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
    .chart-head { display: flex; align-items: center; gap: 10px; min-height: 30px; }
    .grow { flex: 1; }
    .legend { display: inline-flex; align-items: center; flex-wrap: wrap; gap: 6px 14px; font-family: var(--mono); font-size: 0.625rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-muted); }
    .legend > span { display: inline-flex; align-items: center; gap: 6px; }
    .mk { display: inline-block; flex: none; }
    .mk.dot { width: 7px; height: 7px; border-radius: 50%; background: var(--text); }
    .mk.dot.hollow { background: none; box-shadow: inset 0 0 0 1.5px var(--text-muted); }
    .mk.bar { width: 7px; height: 9px; border-radius: 2px; background: var(--text); }
    .mk.bar.hollow { background: none; box-shadow: inset 0 0 0 1.5px var(--text-muted); }
    .mk.line { width: 14px; height: 0; border-top: 1.5px solid var(--text); }
    .mk.line.dashed { border-top: 1.5px dashed var(--text-muted); }
    .kinds { display: inline-flex; padding: 2px; gap: 2px; border-radius: 9px; background: var(--fill); }
    .kind {
      display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 26px; border: 0; border-radius: 7px;
      background: none; color: var(--text-muted); cursor: pointer; transition: background-color 0.15s, color 0.15s;
    }
    .kind:hover { color: var(--text); }
    .kind.is-on { background: var(--surface-solid); color: var(--text); box-shadow: 0 1px 2px rgb(0 0 0 / 0.08); }

    .plot { position: relative; min-width: 0; outline: none; border-radius: 6px; }
    .plot:focus-visible { box-shadow: 0 0 0 2px var(--accent); }
    svg { display: block; overflow: visible; }
    .band { fill: color-mix(in srgb, var(--accent) 9%, transparent); }
    .hit { fill: transparent; cursor: pointer; }
    .hit:hover { fill: color-mix(in srgb, var(--text) 4%, transparent); }
    .dot { fill: var(--text); }
    .dot.ahead { fill: none; stroke: var(--text-muted); stroke-width: 1.2; }
    .dot.picked { fill: var(--accent); }
    .dot.ahead.picked { fill: none; stroke: var(--accent); }
    .dot.none { fill: var(--border); stroke: none; }
    .bar { fill: var(--text); opacity: 0.88; }
    .bar.ahead { fill: none; stroke: var(--text-muted); stroke-width: 1.2; opacity: 1; }
    .bar.picked { fill: var(--accent); opacity: 1; }
    .bar.ahead.picked { fill: none; stroke: var(--accent); }
    .rule { stroke: var(--border); stroke-width: 1; }
    .wave-fill { fill: color-mix(in srgb, var(--text) 6%, transparent); }
    .wave { fill: none; stroke: var(--text); stroke-width: 1.5; stroke-linejoin: round; }
    .wave.ahead { stroke: var(--text-muted); stroke-width: 1.4; stroke-dasharray: 3 3; }
    .row-name { font-size: 11px; font-weight: 600; fill: var(--text); }
    .row-n { font-family: var(--mono); font-size: 9px; font-weight: 600; letter-spacing: 0.06em; fill: var(--text-muted); }
    .empty { font-size: 12px; fill: var(--text-muted); }
    .lead { stroke: var(--text-muted); stroke-width: 1; stroke-dasharray: 1.5 2.5; }
    .lead-dot { fill: var(--text-muted); }
    .lead-text { font-family: var(--mono); font-size: 9.5px; font-weight: 600; letter-spacing: 0.05em; fill: var(--text-muted); }
    .value { font-family: var(--mono); font-size: 11px; font-weight: 700; fill: var(--accent); paint-order: stroke; stroke: var(--surface-solid); stroke-width: 4px; stroke-linejoin: round; }
    .now { stroke: var(--text); stroke-width: 1.5; }
    .now-ring { fill: var(--surface-solid); stroke: var(--danger); stroke-width: 2; }
    .pill { fill: var(--text); }
    .pill-dot { fill: var(--danger); }
    .pill-text { font-family: var(--mono); font-size: 9.5px; font-weight: 700; letter-spacing: 0.06em; fill: var(--surface-solid); }
    .tick { font-family: var(--mono); font-size: 9.5px; font-weight: 600; fill: var(--text-muted); }
    .tick.is-picked { fill: var(--accent); }

    /* A narrow card: the numbers over the drawing, the facts in a row. */
    @container tl (max-width: 660px) {
      .tl { grid-template-columns: minmax(0, 1fr); gap: 14px; }
      .big { font-size: 2.5rem; }
      .stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
      .stats div { flex-direction: column; gap: 2px; }
    }
  `,
})
export class MacTimeline {
  readonly sheets = input.required<readonly SheetWithRows[]>();
  readonly index = input.required<DayIndex>();
  /** The month shown ("2026-11"), the day picked, today. */
  readonly month = input.required<string>();
  readonly picked = input.required<string>();
  readonly today = input.required<string>();
  readonly pick = output<string>();

  readonly kinds = KINDS;
  readonly kind = signal<Kind>(savedKind());
  /** How wide the drawing is now (it follows the card). */
  private readonly width = signal(0);
  private readonly plot = viewChild.required<ElementRef<HTMLElement>>('plot');

  readonly monthLong = computed(() => LONG_MONTH.format(at(`${this.month()}-01`)));
  readonly stats = computed(() => monthStats(this.index(), this.month(), this.today()));
  readonly change = computed(() => {
    const { change } = this.stats();
    if (change === null) return null;
    const month = this.month();
    const before = SHORT_MONTH.format(at(`${addMonths(month, -1)}-01`));
    const partial = this.today().startsWith(month);
    return {
      down: change < 0,
      pct: `${Math.abs(change * 100).toFixed(1)}%`,
      against: partial ? `1–${Number(this.today().slice(8))} ${before}` : LONG_MONTH.format(at(`${addMonths(month, -1)}-01`)),
    };
  });
  readonly busiest = computed(() => {
    const best = this.stats().busiest;
    return best ? `${WEEKDAY_DAY.format(at(best.day))} · ${best.records}` : '—';
  });
  readonly average = computed(() => {
    const average = this.stats().average;
    return average ? average.toFixed(average < 10 ? 1 : 0) : '0';
  });

  /** Every shape of the drawing, laid out for its width. */
  readonly geo = computed(() => {
    const width = this.width();
    if (!width) return null;
    const kind = this.kind();
    const month = this.month();
    const today = this.today();
    const picked = this.picked();
    const { byTable, summary } = this.index();
    const days = monthDays(month).filter((day) => day.startsWith(month));
    const counts = days.map((day) => summary.get(day)?.records ?? 0);
    const most = Math.max(0, ...counts);
    const tables = kind === 'waves' ? monthTables(this.sheets(), this.index(), month) : [];
    const left = kind === 'waves' ? NAMES : 4;
    const height = kind === 'waves' ? TOP + Math.max(1, tables.length) * ROW + BOTTOM : HEIGHT;
    const base = height - BOTTOM;
    const slot = Math.max(4, (width - left - 4) / days.length);
    const x = (i: number) => left + slot * (i + 0.5);
    const ahead = (day: string) => day > today;
    const pickedAt = days.indexOf(picked);

    // Dots: a column a day, as many dots as the day has records (one dot for several when the busiest day wouldn't fit).
    const dots: { x: number; y: number; r: number; ahead: boolean; picked: boolean; none: boolean }[] = [];
    const size = Math.max(4, Math.min(8, slot * 0.5));
    const step = size + Math.max(2, size * 0.4);
    const room = Math.max(1, Math.floor((base - TOP - 4) / step));
    const unit = Math.max(1, Math.ceil(most / room));
    // Bars: a bar a day, as tall as its records against the busiest day.
    const bars: { x: number; y: number; w: number; h: number; r: number; ahead: boolean; picked: boolean }[] = [];
    const barW = Math.max(3, Math.min(14, slot * 0.5));
    const tops: number[] = [];
    days.forEach((day, i) => {
      const n = counts[i];
      const isPicked = i === pickedAt;
      if (kind === 'dots') {
        const many = n ? Math.ceil(n / unit) : 0;
        if (!many) dots.push({ x: x(i), y: base - size / 2, r: 1.2, ahead: false, picked: false, none: true });
        for (let k = 0; k < many; k++) dots.push({ x: x(i), y: base - size / 2 - k * step, r: size / 2, ahead: ahead(day), picked: isPicked, none: false });
        tops.push(many ? base - (many - 1) * step - size : base);
      } else if (kind === 'bars') {
        const h = n && most ? Math.max(2, (n / most) * (base - TOP - 4)) : 0;
        if (h) bars.push({ x: x(i) - barW / 2, y: base - h, w: barW, h, r: Math.min(3, barW / 2), ahead: ahead(day), picked: isPicked });
        tops.push(base - h);
      } else {
        tops.push(TOP);
      }
    });

    // Waves: a line for each table in its own row, as high as its own busiest day (dashed after today), a light shade under it.
    const lastPast = days.filter((day) => !ahead(day)).length - 1;
    const rows = tables.map((table, r) => {
      const rowBase = TOP + (r + 1) * ROW;
      const values = days.map((day) => byTable.get(day)?.find((count) => count.sheetId === table.sheetId)?.records ?? 0);
      const top = Math.max(1, ...values);
      const ceiling = rowBase - WAVE;
      const points = values.map((value, i) => [x(i), rowBase - (value / top) * WAVE] as const);
      const past = lastPast >= 0 ? points.slice(0, lastPast + 1) : [];
      const later = lastPast >= 0 ? points.slice(lastPast) : points;
      return {
        sheetId: table.sheetId,
        base: rowBase,
        name: table.title.length > 16 ? `${table.title.slice(0, 15)}…` : table.title,
        count: `${table.total.toLocaleString('en-US')} ${table.total === 1 ? 'RECORD' : 'RECORDS'}`,
        mid: rowBase - ROW / 2,
        // Shaded up to today only: what is dated after it is the dashed line alone, as the dots after today are hollow.
        fill: past.length > 1 ? `${smooth(past, rowBase, ceiling)} L${round(x(lastPast))},${rowBase} L${round(x(0))},${rowBase} Z` : '',
        past: past.length > 1 ? smooth(past, rowBase, ceiling) : '',
        ahead: later.length > 1 ? smooth(later, rowBase, ceiling) : '',
      };
    });

    // Today, if it is in this month: its pill kept inside the drawing.
    const todayAt = days.indexOf(today);
    const text = `TODAY ${Number(today.slice(8))}`;
    const pillW = 26 + text.length * 6.2;
    const todayMark = todayAt >= 0 ? { x: x(todayAt), pillX: Math.min(Math.max(x(todayAt) - pillW / 2, 0), width - pillW), pillW, text } : null;

    // The busiest day, named over its column, unless Today's pill is in the way (or it is the waves, a line for each table).
    const best = this.stats().busiest;
    const bestAt = best ? days.indexOf(best.day) : -1;
    const label = best ? `${Number(best.day.slice(8))} ${SHORT_MONTH.format(at(best.day)).toUpperCase()} · BUSIEST` : '';
    const labelW = label.length * 6;
    const labelX = bestAt >= 0 ? Math.min(Math.max(x(bestAt) - 3, 0), width - labelW - 8) : 0;
    const clear = !todayMark || labelX > todayMark.pillX + todayMark.pillW + 6 || labelX + labelW + 8 < todayMark.pillX;
    const busiest = kind !== 'waves' && bestAt >= 0 && clear ? { x: x(bestAt), y: tops[bestAt] ?? base, labelX, text: label } : null;

    return {
      width,
      height,
      top: TOP,
      base,
      left,
      slot,
      unit: kind === 'dots' ? unit : 1,
      dots,
      bars,
      rows,
      busiest,
      today: todayMark,
      picked: pickedAt >= 0 ? { x: x(pickedAt) - slot / 2, y: tops[pickedAt] ?? base, value: kind === 'waves' ? 0 : counts[pickedAt] } : null,
      ticks: days
        .map((day, i) => ({ x: x(i), text: day.slice(8), picked: i === pickedAt, show: i % 3 === 0 || i === pickedAt }))
        .filter((tick) => tick.show),
      hits: days.map((day, i) => {
        const has = byTable.get(day) ?? [];
        const what = has.length ? has.map((count) => `${count.title} ${count.records}`).join(', ') : 'nothing dated';
        return { iso: day, x: x(i) - slot / 2, title: `${SHORT.format(at(day))}: ${has.length ? `${plural(counts[i], 'record')} (${what})` : what}` };
      }),
    };
  });

  constructor() {
    const destroy = inject(DestroyRef);
    afterNextRender(() => {
      const node = this.plot().nativeElement;
      const measure = () => this.width.set(Math.floor(node.clientWidth));
      measure();
      const resize = new ResizeObserver(measure);
      resize.observe(node);
      destroy.onDestroy(() => resize.disconnect());
    });
  }

  setKind(kind: Kind) {
    this.kind.set(kind);
    try {
      localStorage.setItem(KIND_KEY, kind);
    } catch {
      /* kept for this run only */
    }
  }

  /** ← → the day before or after (the month follows). */
  key(event: KeyboardEvent) {
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (!step) return;
    event.preventDefault();
    this.pick.emit(addDays(this.picked(), step));
  }
}
