import { ChangeDetectionStrategy, Component, computed, input, model, signal } from '@angular/core';

export interface AreaSeries {
  label: string;
  colour: string;
  /** One value per day of the chart's `days`. */
  values: number[];
  /** Write the series' peak over its point. */
  peak?: boolean;
}

interface Pt {
  x: number;
  y: number;
}

const PAD = { left: 38, right: 14, top: 22, bottom: 26 };
/** In day by day, the y-axis stays still beside the scrolling days, so the days start close to it. */
const SCROLL_LEFT = 10;
let chartIds = 0;

/** A day (yyyy-mm-dd) as a UTC time. */
const at = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The top of the axis and its step: 1, 2, 2.5 or 5 times a power of ten, giving 3 to 5 lines. */
export function niceScale(max: number): { top: number; step: number } {
  if (!(max > 0)) return { top: 4, step: 1 };
  const raw = max / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * power >= raw) ?? 10) * power;
  return { top: Math.ceil(max / step) * step, step };
}

/** A smooth line through the points that never dips under a low point or over a high one (monotone cubic), so a flat run of 0 stays flat. */
export function smoothPath(points: Pt[]): string {
  const n = points.length;
  if (!n) return '';
  const f = (v: number) => +v.toFixed(1);
  if (n === 1) return `M${f(points[0].x)},${f(points[0].y)}`;
  const h: number[] = [];
  const s: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    h.push(points[i + 1].x - points[i].x);
    s.push((points[i + 1].y - points[i].y) / h[i]);
  }
  const t: number[] = new Array(n);
  t[0] = s[0];
  t[n - 1] = s[n - 2];
  for (let i = 1; i < n - 1; i++) {
    t[i] = s[i - 1] * s[i] <= 0 ? 0 : (3 * (h[i - 1] + h[i])) / ((h[i] + 2 * h[i - 1]) / s[i - 1] + (h[i - 1] + 2 * h[i]) / s[i]);
  }
  let d = `M${f(points[0].x)},${f(points[0].y)}`;
  for (let i = 0; i < n - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    d += ` C${f(a.x + h[i] / 3)},${f(a.y + (t[i] * h[i]) / 3)} ${f(b.x - h[i] / 3)},${f(b.y - (t[i + 1] * h[i]) / 3)} ${f(b.x)},${f(b.y)}`;
  }
  return d;
}

/**
 * The harvest by day as soft areas over their lines (series overlap, they do not stack): a gradient under each line, a dot on every day
 * something was harvested, a number only over each peak, and the day's full numbers in a tip when the pointer is over it.
 */
@Component({
  selector: 'app-harvest-area-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="hac-head">
      <h3 class="hac-title">
        @if (swatch()) {
          <span class="hac-swatch" [style.background]="swatch()"></span>
        }
        {{ heading() }}
      </h3>
      <div class="hac-legend">
        @for (item of legend(); track item.label) {
          @if (selectable()) {
            <button type="button" class="hac-chip is-pick" [class.is-off]="!item.on" [attr.aria-pressed]="picked().size > 0 && item.on" [title]="'Show only ' + item.label + ' (Ctrl or ⌘ click to add more)'" (click)="pick(item.label, $event)"><i [style.background]="item.colour"></i>{{ item.label }}@if (totals()) {<b>{{ item.total }}</b>}</button>
          } @else {
            <span class="hac-chip"><i [style.background]="item.colour"></i>{{ item.label }}@if (totals()) {<b>{{ item.total }}</b>}</span>
          }
        }
      </div>
    </div>
    <div class="hac-body" [class.is-scroll]="scrolling()">
      @if (scrolling()) {
        <svg class="hac-yaxis" [attr.width]="left" [attr.height]="height()" [attr.viewBox]="'0 0 ' + left + ' ' + height()" aria-hidden="true">
          @for (tick of yTicks(); track tick.value) {
            <text class="hac-axis" [attr.x]="left - 8" [attr.y]="tick.y + 4" text-anchor="end">{{ tick.text }}</text>
          }
        </svg>
      }
      <div class="hac-scroller" [class.is-scroll]="scrolling()">
        <div class="hac-inner" [style.width.px]="scrolling() ? totalWidth() : null">
          <svg class="hac-svg" [attr.viewBox]="'0 0 ' + totalWidth() + ' ' + height()" [style.width.px]="scrolling() ? totalWidth() : null" role="img" [attr.aria-label]="heading() + ' harvest by day'" (mouseleave)="hover.set(null)">
            <defs>
              @for (line of drawn(); track line.label; let i = $index) {
                <linearGradient [attr.id]="id + '-' + i" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" [attr.stop-color]="line.colour" stop-opacity="0.2" />
                  <stop offset="100%" [attr.stop-color]="line.colour" stop-opacity="0.02" />
                </linearGradient>
              }
            </defs>
            @for (tick of yTicks(); track tick.value) {
              <line class="hac-grid" [attr.x1]="padLeft()" [attr.x2]="totalWidth() - right" [attr.y1]="tick.y" [attr.y2]="tick.y" />
              @if (!scrolling()) {
                <text class="hac-axis" [attr.x]="left - 8" [attr.y]="tick.y + 4" text-anchor="end">{{ tick.text }}</text>
              }
            }
            @for (tick of xTicks(); track tick.x) {
              <line class="hac-tick" [attr.x1]="tick.x" [attr.x2]="tick.x" [attr.y1]="base()" [attr.y2]="base() + 4" />
              <text class="hac-axis" [class.is-strong]="tick.strong" [attr.x]="tick.x" [attr.y]="base() + 18" text-anchor="middle">{{ tick.text }}</text>
            }
            @if (hover() !== null) {
              <line class="hac-guide" [attr.x1]="x(hover()!)" [attr.x2]="x(hover()!)" [attr.y1]="top" [attr.y2]="base()" />
            }
            @for (line of drawn(); track line.label; let i = $index) {
              <path class="hac-area" [attr.d]="line.area" [attr.fill]="'url(#' + id + '-' + i + ')'" />
              <path class="hac-line" [attr.d]="line.path" [attr.stroke]="line.colour" />
              @for (dot of line.dots; track dot.i) {
                @if (dots() || hover() === dot.i) {
                  <circle class="hac-dot" [attr.cx]="dot.x" [attr.cy]="dot.y" [attr.r]="hover() === dot.i ? 4.5 : 2.2" [attr.fill]="hover() === dot.i ? '#fff' : line.colour" [attr.stroke]="line.colour" />
                }
              }
              @if (line.peak; as peak) {
                <text class="hac-num" [attr.x]="peak.x" [attr.y]="peak.y - 9" [attr.fill]="line.colour" text-anchor="middle">{{ peak.text }}</text>
              }
            }
            @if (empty()) {
              <text class="hac-empty" [attr.x]="(padLeft() + totalWidth() - right) / 2" [attr.y]="(top + base()) / 2" text-anchor="middle">No harvest yet</text>
            }
            @for (day of days(); track day; let i = $index) {
              <rect class="hac-hit" [attr.x]="x(i) - step() / 2" [attr.y]="top" [attr.width]="step()" [attr.height]="base() - top" (mouseenter)="hover.set(i)" />
            }
          </svg>
          @if (tip(); as tip) {
            <div class="hac-tip" [style.left.px]="scrolling() ? tip.x : null" [style.left.%]="scrolling() ? null : tip.at" [class.is-right]="tip.edge === 'right'" [class.is-left]="tip.edge === 'left'">
              <strong>{{ tip.date }}</strong>
              @for (row of tip.rows; track row.label) {
                <span class="hac-row"><i [style.background]="row.colour"></i>{{ row.label }}<b>{{ row.text }}</b></span>
              } @empty {
                <span class="hac-none">No harvest</span>
              }
            </div>
          }
        </div>
      </div>
    </div>
  `,
  styles: `
    :host { display: block; }
    .hac-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin-bottom: 6px; }
    .hac-title { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 0.9375rem; font-weight: 600; letter-spacing: -0.01em; color: var(--text, #1d1d1f); }
    .hac-swatch { width: 10px; height: 10px; border-radius: 50%; box-shadow: 0 0 0 3px rgba(0, 0, 0, 0.06); }
    .hac-legend { display: flex; flex-wrap: wrap; gap: 6px; margin-left: auto; }
    .hac-chip { display: inline-flex; align-items: center; gap: 6px; padding: 2px 8px 2px 0; font-size: 0.75rem; color: var(--text-muted, #8a8a93); }
    .hac-chip.is-pick { border: 0; background: transparent; font: inherit; font-size: 0.75rem; padding: 3px 9px 3px 7px; border-radius: 999px; cursor: pointer; transition: background 0.15s, opacity 0.15s; }
    .hac-chip.is-pick:hover { background: rgba(120, 120, 128, 0.1); color: var(--text, #1d1d1f); }
    .hac-chip.is-pick[aria-pressed='true'] { background: rgba(120, 120, 128, 0.14); color: var(--text, #1d1d1f); font-weight: 600; }
    .hac-chip.is-off { opacity: 0.4; }
    .hac-chip i, .hac-row i { width: 8px; height: 8px; border-radius: 50%; flex: none; }
    .hac-chip b { font-weight: 500; color: var(--text, #1d1d1f); font-variant-numeric: tabular-nums; }
    .hac-body { position: relative; display: flex; }
    .hac-yaxis { flex: none; display: block; }
    .hac-scroller { flex: 1; min-width: 0; }
    .hac-scroller.is-scroll { overflow-x: auto; overflow-y: hidden; padding-bottom: 6px; scrollbar-width: thin; }
    .hac-inner { position: relative; }
    .hac-svg { display: block; width: 100%; height: auto; font-family: inherit; }
    .is-scroll .hac-svg { width: auto; max-width: none; }
    .hac-axis.is-strong { font-weight: 600; fill: var(--text, #1d1d1f); }
    .hac-grid { stroke: rgba(120, 120, 128, 0.14); stroke-width: 1; }
    .hac-tick { stroke: rgba(120, 120, 128, 0.25); stroke-width: 1; }
    .hac-axis { font-size: 10.5px; fill: var(--text-muted, #9a9aa3); font-variant-numeric: tabular-nums; }
    .hac-guide { stroke: rgba(120, 120, 128, 0.45); stroke-width: 1; }
    .hac-line { fill: none; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
    .hac-dot { stroke-width: 1.5; transition: r 0.12s; }
    .hac-num { font-size: 11px; font-weight: 600; paint-order: stroke; stroke: var(--surface-solid, #fff); stroke-width: 3px; stroke-linejoin: round; font-variant-numeric: tabular-nums; }
    .hac-hit { fill: transparent; }
    .hac-empty { font-size: 13px; fill: var(--text-muted, #9a9aa3); }
    .hac-tip { position: absolute; top: 0; transform: translateX(-50%); display: flex; flex-direction: column; gap: 3px; width: max-content; min-width: 150px; white-space: nowrap; padding: 8px 10px; border-radius: 10px; background: var(--surface-solid, #fff); box-shadow: 0 6px 20px rgba(0, 0, 0, 0.14), 0 0 0 1px rgba(0, 0, 0, 0.05); font-size: 0.75rem; pointer-events: none; z-index: 2; }
    .hac-tip.is-right { transform: translateX(-100%); }
    .hac-tip.is-left { transform: translateX(0); }
    .hac-tip strong { font-weight: 600; margin-bottom: 2px; }
    .hac-row { display: flex; align-items: center; gap: 6px; color: var(--text-muted, #6b6b73); }
    .hac-row b { margin-left: auto; padding-left: 12px; font-weight: 600; color: var(--text, #1d1d1f); font-variant-numeric: tabular-nums; }
    .hac-none { color: var(--text-muted, #6b6b73); }
  `,
})
export class HarvestAreaChart {
  /** Not `title`: a title attribute on the element would pop up as the browser's own tip. */
  readonly heading = input('');
  /** The totals in the legend (off where there are many lines: the tip has them). */
  readonly totals = input(true);
  /** A dot on each harvest day. */
  readonly dots = input(true);
  /** Each day something was harvested is its own peak, dropping to 0 either side (for charts of a single plot). */
  readonly peaks = input(false);
  /** The names in the legend can be picked, to show only those lines. */
  readonly selectable = input(false);
  /** A dot in the title (a zone's colour). */
  readonly swatch = input('');
  /** Every day along the bottom (yyyy-mm-dd), in order. */
  readonly days = input.required<string[]>();
  readonly series = input.required<AreaSeries[]>();
  readonly width = input(560);
  /** Day by day: each day this many pixels wide, the chart as long as the days need and scrolling sideways. Null: all the days fit the width. */
  readonly dayWidth = input<number | null>(null);
  readonly height = input(250);

  readonly id = `hac${chartIds++}`;
  readonly scrolling = computed(() => this.dayWidth() !== null && this.days().length > 1);
  readonly left = PAD.left;
  readonly padLeft = computed(() => (this.scrolling() ? SCROLL_LEFT : PAD.left));
  /** What the drawing is wide: the width given, or (day by day) what the days take. */
  readonly totalWidth = computed(() => (this.scrolling() ? this.padLeft() + PAD.right + (this.days().length - 1) * this.dayWidth()! : this.width()));
  readonly right = PAD.right;
  readonly top = PAD.top;
  readonly base = computed(() => this.height() - PAD.bottom);
  readonly hover = signal<number | null>(null);

  /** The series picked in the legend (by name); none picked: all are shown. */
  readonly picked = model<ReadonlySet<string>>(new Set());
  /** The series drawn: the ones picked, or all. */
  readonly visible = computed(() => (this.picked().size ? this.series().filter((item) => this.picked().has(item.label)) : this.series()));

  /** A click on a name shows only that one; the same again shows all; Ctrl / ⌘ / Shift adds it to (or takes it off) the ones shown. */
  pick(label: string, event: MouseEvent) {
    const now = new Set(this.picked());
    if (event.ctrlKey || event.metaKey || event.shiftKey) {
      if (now.has(label)) now.delete(label);
      else now.add(label);
    } else if (now.size === 1 && now.has(label)) now.clear();
    else {
      now.clear();
      now.add(label);
    }
    this.picked.set(now);
    this.hover.set(null);
  }

  /** The axis is worked out from every series, not only the ones shown: picking some in the legend does not zoom the chart. */
  private readonly scale = computed(() => niceScale(Math.max(0, ...this.series().flatMap((item) => item.values))));
  readonly step = computed(() => (this.days().length < 2 ? this.totalWidth() - this.padLeft() - PAD.right : (this.totalWidth() - this.padLeft() - PAD.right) / (this.days().length - 1)));

  x(index: number) {
    return this.days().length < 2 ? (this.padLeft() + this.totalWidth() - PAD.right) / 2 : this.padLeft() + index * this.step();
  }
  private y(value: number) {
    return this.base() - (value / this.scale().top) * (this.base() - PAD.top);
  }

  /** Nothing harvested in any of its series. */
  readonly empty = computed(() => this.visible().every((item) => item.values.every((value) => !(value > 0))));

  readonly yTicks = computed(() => {
    const { top, step } = this.scale();
    const ticks: { value: number; y: number; text: string }[] = [];
    for (let value = 0; value <= top + step / 1000; value += step) ticks.push({ value, y: this.y(value), text: String(+value.toFixed(2)) });
    return ticks;
  });

  /** Under a month long: a label each week ("1 Nov"). Longer: each month's first day ("Nov", "Jan 2027"), spaced so the words never touch. */
  readonly xTicks = computed(() => {
    const days = this.days();
    if (!days.length) return [];
    const label = (iso: string) => `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]}`;
    // Day by day: every day's number, the first of a month (and the first day) with its month, a year too in January.
    if (this.scrolling()) {
      return days.map((day, index) => {
        const first = index === 0 || day.slice(8) === '01';
        return { x: this.x(index), strong: first, text: first ? `${label(day)}${day.slice(5, 7) === '01' ? ' ' + day.slice(0, 4) : ''}` : String(+day.slice(8, 10)) };
      });
    }
    if (days.length <= 35) return days.flatMap((day, index) => (index % 7 === 0 ? [{ x: this.x(index), strong: false, text: label(day) }] : []));
    const firsts = days.flatMap((day, index) => (day.slice(8) === '01' ? [{ index, day }] : []));
    const every = Math.max(1, Math.ceil(firsts.length / Math.max(2, Math.floor((this.totalWidth() - PAD.left - PAD.right) / 62))));
    return firsts
      .filter((_, k) => k % every === 0)
      .map(({ index, day }) => ({ x: this.x(index), strong: false, text: day.slice(5, 7) === '01' || index === firsts[0].index ? `${MONTHS[+day.slice(5, 7) - 1]} ${day.slice(0, 4)}` : MONTHS[+day.slice(5, 7) - 1] }));
  });

  readonly legend = computed(() => this.series().map((item) => ({ label: item.label, colour: item.colour, on: !this.picked().size || this.picked().has(item.label), total: `${format(item.values.reduce((a, b) => a + b, 0))} kg` })));

  readonly drawn = computed(() => {
    const base = this.base();
    return this.visible().map((item) => {
      const points = item.values.map((value, index) => ({ x: this.x(index), y: this.y(value) }));
      // Every harvest day is its own peak: the line drops to 0 either side of it, so two harvests on back to back days
      // are two peaks with a dip between them, not one slope from the first to the second.
      const reach = this.peaks() && points.length > 1 ? (points[1].x - points[0].x) * 0.3 : 0;
      const shaped: Pt[] = item.values.flatMap((value, index) =>
        value > 0 && reach > 0 ? [{ x: points[index].x - reach, y: base }, points[index], { x: points[index].x + reach, y: base }] : [points[index]],
      );
      const path = smoothPath(shaped);
      const area = shaped.length > 1 ? `${path} L${shaped[shaped.length - 1].x.toFixed(1)},${base} L${shaped[0].x.toFixed(1)},${base} Z` : '';
      // A dot on each day something was harvested.
      const dots = item.values.flatMap((value, index) => (value > 0 ? [{ i: index, x: points[index].x, y: points[index].y }] : []));
      const max = Math.max(0, ...item.values);
      const at = item.values.indexOf(max);
      return { label: item.label, colour: item.colour, path, area, dots, peak: item.peak && max > 0 ? { x: points[at].x, y: points[at].y, text: format(max) } : null };
    });
  });

  /** What the pointer is on: the day, and what each series gave on it (the ones that gave nothing left out, the biggest first). */
  readonly tip = computed(() => {
    const index = this.hover();
    const day = index === null ? null : this.days()[index];
    if (index === null || !day) return null;
    const rows = this.visible()
      .map((item) => ({ label: item.label, colour: item.colour, value: item.values[index] ?? 0 }))
      .filter((row) => row.value > 0)
      .sort((a, b) => b.value - a.value)
      .map((row) => ({ label: row.label, colour: row.colour, text: `${format(row.value)} kg` }));
    const date = new Date(at(day)).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    const x = this.x(index);
    // Near an end the tip is held inside (all the days: by share of the width; day by day: by pixels, the scrolling part is clipped).
    const edge = this.scrolling() ? (x < 100 ? 'left' : x > this.totalWidth() - 100 ? 'right' : null) : (x / this.width()) * 100 < 32 ? 'left' : (x / this.width()) * 100 > 68 ? 'right' : null;
    return { x, at: (x / this.totalWidth()) * 100, edge, date, rows };
  });
}

function format(value: number) {
  return (+value.toFixed(1)).toLocaleString('en-GB');
}
