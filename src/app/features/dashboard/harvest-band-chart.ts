import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import { niceScale } from './harvest-area-chart';

export interface BandPoint {
  label: string;
  value: number;
}

export type BandStatus = 'low' | 'normal' | 'expected' | 'high';

export interface BandStats {
  n: number;
  mean: number;
  /** Sample standard deviation (Google Sheets' STDEV.S): 0 when there is only one value. */
  sd: number;
  /** For each value: how it sits against the mean ± 1σ and ± 2σ. */
  status: BandStatus[];
  counts: Record<BandStatus, number>;
}

/** The mean, σ and where each value falls: within ±1σ normal, within ±2σ expected, past that a low-yield alert or a peak surge. */
export function bandStats(values: number[]): BandStats {
  const n = values.length;
  const mean = n ? values.reduce((a, b) => a + b, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(values.reduce((sum, x) => sum + (x - mean) ** 2, 0) / (n - 1)) : 0;
  const status = values.map((x): BandStatus => {
    const gap = x - mean;
    if (Math.abs(gap) <= sd + 1e-9) return 'normal';
    if (Math.abs(gap) <= 2 * sd + 1e-9) return 'expected';
    return gap < 0 ? 'low' : 'high';
  });
  const counts: Record<BandStatus, number> = { low: 0, normal: 0, expected: 0, high: 0 };
  for (const item of status) counts[item]++;
  return { n, mean, sd, status, counts };
}

const PAD = { left: 38, right: 14, top: 14, bottom: 26 };
const COLOURS: Record<BandStatus, string> = { normal: '#3a9d6b', expected: '#3a9d6b', low: '#d64545', high: '#e08a00' };
const WORDS: Record<BandStatus, string> = { normal: 'Normal harvest', expected: 'Expected variation', low: 'Low-yield alert', high: 'Peak surge' };
const num = (value: number) => String(+value.toFixed(1));

/**
 * How steady a plot's harvest is, in standard deviations: each harvest day's total as a dot, the mean as a dashed line, a green band for
 * ± 1σ (normal) and a paler one for ± 2σ (expected). A day past 2σ is red (low-yield alert) or amber (peak surge).
 */
@Component({
  selector: 'app-harvest-band-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="hbc-head">
      <h3 class="hbc-title">{{ heading() }}</h3>
      @if (model(); as m) {
        <span class="hbc-note">mean {{ m.mean }} kg · σ {{ m.sd }} kg</span>
      }
    </div>
    @if (model(); as m) {
      <div class="hbc-body" (pointerleave)="hover.set(null)">
        <svg class="hbc-svg" [attr.viewBox]="'0 0 ' + width() + ' ' + height()" role="img" [attr.aria-label]="heading()">
          @for (tick of m.ticks; track tick.value) {
            <line class="hbc-grid" [attr.x1]="padLeft" [attr.x2]="width() - padRight" [attr.y1]="tick.y" [attr.y2]="tick.y" />
            <text class="hbc-axis" [attr.x]="padLeft - 8" [attr.y]="tick.y + 4" text-anchor="end">{{ tick.text }}</text>
          }
          <rect class="hbc-band2" [attr.x]="padLeft" [attr.width]="width() - padLeft - padRight" [attr.y]="m.b2.y" [attr.height]="m.b2.h" />
          <rect class="hbc-band1" [attr.x]="padLeft" [attr.width]="width() - padLeft - padRight" [attr.y]="m.b1.y" [attr.height]="m.b1.h" />
          <line class="hbc-mean" [attr.x1]="padLeft" [attr.x2]="width() - padRight" [attr.y1]="m.meanY" [attr.y2]="m.meanY" />
          <text class="hbc-meantext" [attr.x]="width() - padRight" [attr.y]="m.meanY - 5" text-anchor="end">mean {{ m.mean }}</text>
          @for (x of m.xTicks; track x.x) {
            <text class="hbc-axis" [attr.x]="x.x" [attr.y]="height() - 8" text-anchor="middle">{{ x.text }}</text>
          }
          <polyline class="hbc-line" [attr.points]="m.line" />
          @for (dot of m.dots; track dot.i) {
            <circle class="hbc-dot" [attr.cx]="dot.x" [attr.cy]="dot.y" [attr.r]="hover() === dot.i ? 6 : 4.5" [attr.fill]="dot.colour" />
            <rect class="hbc-hit" [attr.x]="dot.x - m.slot / 2" [attr.width]="m.slot" [attr.y]="0" [attr.height]="height()" (pointerenter)="hover.set(dot.i)" />
          }
        </svg>
        @if (tip(); as t) {
          <div class="hbc-tip" [style.left.%]="(t.x / width()) * 100">
            <b>{{ t.label }}</b>
            <span>{{ t.value }} kg</span>
            <span class="hbc-state" [style.color]="t.colour">{{ t.word }} · {{ t.sigma }}</span>
          </div>
        }
      </div>
      <table class="hbc-table">
        <thead><tr><th>Interval</th><th>Yield range</th><th>Days</th><th>Use</th></tr></thead>
        <tbody>
          @for (row of m.rows; track row.word) {
            <tr><td><i [style.background]="row.colour"></i>{{ row.name }}</td><td>{{ row.range }}</td><td>{{ row.days }}</td><td>{{ row.word }}</td></tr>
          }
        </tbody>
      </table>
    } @else {
      <p class="hbc-none">Needs at least 3 harvest days to work out a spread.</p>
    }
  `,
  styles: `
    app-harvest-band-chart { display: block; position: relative; }
    .hbc-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin-bottom: 6px; }
    .hbc-title { margin: 0; font-size: 0.9375rem; font-weight: 600; letter-spacing: -0.01em; color: var(--text, #1d1d1f); }
    .hbc-note { margin-left: auto; font-size: 0.75rem; color: var(--text-muted, #8a8a93); font-variant-numeric: tabular-nums; }
    .hbc-body { position: relative; }
    .hbc-svg { display: block; width: 100%; height: auto; font-family: inherit; }
    .hbc-grid { stroke: rgba(120, 120, 128, 0.14); stroke-width: 1; }
    .hbc-axis { font-size: 10.5px; fill: var(--text-muted, #9a9aa3); font-variant-numeric: tabular-nums; }
    .hbc-band2 { fill: rgba(58, 157, 107, 0.1); }
    .hbc-band1 { fill: rgba(58, 157, 107, 0.2); }
    .hbc-mean { stroke: rgba(29, 29, 31, 0.55); stroke-width: 1.25; stroke-dasharray: 5 4; }
    .hbc-meantext { font-size: 10.5px; fill: var(--text-muted, #6b6b73); font-variant-numeric: tabular-nums; }
    .hbc-line { fill: none; stroke: rgba(120, 120, 128, 0.4); stroke-width: 1.25; stroke-linejoin: round; }
    .hbc-dot { stroke: var(--surface-solid, #fff); stroke-width: 1.75; transition: r 0.12s; }
    .hbc-hit { fill: transparent; }
    .hbc-tip { position: absolute; top: 0; transform: translateX(-50%); display: flex; flex-direction: column; gap: 2px; width: max-content; white-space: nowrap; padding: 7px 10px; border-radius: 10px; background: var(--surface-solid, #fff); box-shadow: 0 6px 20px rgba(0, 0, 0, 0.14), 0 0 0 1px rgba(0, 0, 0, 0.05); font-size: 0.75rem; pointer-events: none; z-index: 2; }
    .hbc-state { font-weight: 600; }
    .hbc-none { margin: 6px 0; font-size: 0.8125rem; color: var(--text-muted, #8a8a93); }
    .hbc-table { width: 100%; margin-top: 8px; border-collapse: collapse; font-size: 0.75rem; font-variant-numeric: tabular-nums; }
    .hbc-table th { text-align: left; padding: 4px 6px; font-weight: 600; font-size: 0.6875rem; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-muted, #8a8a93); }
    .hbc-table td { padding: 5px 6px; border-top: 1px solid rgba(120, 120, 128, 0.14); }
    .hbc-table td:first-child { white-space: nowrap; }
    .hbc-table i { display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%; }
  `,
  host: { class: 'hbc' },
})
export class HarvestBandChart {
  readonly heading = input('Harvest spread (σ)');
  /** One point per harvest day, oldest first. */
  readonly points = input.required<BandPoint[]>();
  readonly width = input(440);
  readonly height = input(230);

  readonly padLeft = PAD.left;
  readonly padRight = PAD.right;
  readonly hover = signal<number | null>(null);

  private readonly stats = computed(() => bandStats(this.points().map((item) => item.value)));

  readonly model = computed(() => {
    const points = this.points();
    const s = this.stats();
    if (s.n < 3) return null;
    const w = this.width();
    const h = this.height();
    const lo1 = s.mean - s.sd;
    const hi1 = s.mean + s.sd;
    const lo2 = s.mean - 2 * s.sd;
    const hi2 = s.mean + 2 * s.sd;
    const { top, step } = niceScale(Math.max(hi2, ...points.map((item) => item.value)));
    const plotH = h - PAD.top - PAD.bottom;
    const y = (value: number) => PAD.top + plotH - (Math.min(Math.max(value, 0), top) / top) * plotH;
    const slot = (w - PAD.left - PAD.right) / s.n;
    const x = (i: number) => PAD.left + slot * (i + 0.5);
    const ticks: { value: number; y: number; text: string }[] = [];
    for (let value = 0; value <= top + step / 1000; value += step) ticks.push({ value, y: y(value), text: num(value) });
    const every = Math.max(1, Math.ceil(s.n / Math.max(2, Math.floor((w - PAD.left - PAD.right) / 52))));
    const xTicks = points.flatMap((item, i) => (i % every === 0 ? [{ x: x(i), text: item.label }] : []));
    const dots = points.map((item, i) => ({ i, x: x(i), y: y(item.value), colour: COLOURS[s.status[i]] }));
    const band = (lo: number, hi: number) => ({ y: y(hi), h: Math.max(0, y(Math.max(lo, 0)) - y(hi)) });
    const range = (lo: number, hi: number) => `${num(Math.max(lo, 0))} to ${num(hi)} kg`;
    const rows = [
      { name: '± 1σ', range: range(lo1, hi1), days: s.counts.normal, word: WORDS.normal, colour: COLOURS.normal },
      { name: '± 2σ', range: range(lo2, hi2), days: s.counts.normal + s.counts.expected, word: WORDS.expected, colour: 'rgba(58, 157, 107, 0.45)' },
      { name: 'Below −2σ', range: `under ${num(Math.max(lo2, 0))} kg`, days: s.counts.low, word: WORDS.low, colour: COLOURS.low },
      { name: 'Above +2σ', range: `over ${num(hi2)} kg`, days: s.counts.high, word: WORDS.high, colour: COLOURS.high },
    ];
    return { mean: num(s.mean), sd: num(s.sd), ticks, xTicks, dots, slot, rows, meanY: y(s.mean), b1: band(lo1, hi1), b2: band(lo2, hi2), line: dots.map((dot) => `${dot.x.toFixed(1)},${dot.y.toFixed(1)}`).join(' ') };
  });

  readonly tip = computed(() => {
    const i = this.hover();
    const m = this.model();
    const point = i === null ? undefined : this.points()[i];
    if (i === null || !m || !point) return null;
    const s = this.stats();
    const status = s.status[i];
    const z = s.sd > 0 ? (point.value - s.mean) / s.sd : 0;
    return { x: m.dots[i].x, label: point.label, value: num(point.value), word: WORDS[status], colour: COLOURS[status], sigma: `${z >= 0 ? '+' : '−'}${Math.abs(z).toFixed(1)}σ` };
  });
}
