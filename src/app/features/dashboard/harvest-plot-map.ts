import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import type { SheetWithRows } from '@core/models';
import type { MapShape } from '@shared/map/mac-map';
import { MacMap3d } from '@shared/map/mac-map-3d';
import { buildZoneLayout, mapCentre, sectionPalette, type ZoneCell } from '@shared/map/zone-layout';
import { Icon } from '@shared/ui/icon';
import { shadeOf } from '../zone-map/plot-views';
import { RIPE_COLOR, UNRIPE_COLOR } from './dashboard-model';
import { HarvestAreaChart, type AreaSeries } from './harvest-area-chart';
import { bandStats, HarvestBandChart, type BandPoint } from './harvest-band-chart';
import { type HarvestVisuals, plotKey } from './harvest-visuals';

const dateText = (iso: string) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10))).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The Zone Map's Harvest red, its shades from light (little) to dark (much). */
const HARVEST_RED = '#dc2626';
/** A colour faded most of the way to white: a plot left out of what the key picked. */
const pale = (hex: string) => `#${[1, 3, 5].map((at) => Math.round(parseInt(hex.slice(at, at + 2), 16) * 0.28 + 255 * 0.72).toString(16).padStart(2, '0')).join('')}`;
const kg = (value: number) => `${(+value.toFixed(1)).toLocaleString('en-GB')} kg`;

/**
 * Harvest's plot map, in 3D on the satellite as the Zone Map draws it: a harvested plot in its zone number's colour (a plot with no harvest
 * has no colour, only its outline). Clicking a plot opens its harvest down the right side: its totals, its days as a graph and as a list.
 */
@Component({
  selector: 'app-harvest-plot-map',
  imports: [MacMap3d, HarvestAreaChart, HarvestBandChart, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (centre(); as at) {
      <div class="pm-box">
        <app-mac-map-3d [latitude]="at.lat" [longitude]="at.lng" name="Farm" [shapes]="shapes()" [selected]="pickedId()" [fitOnOpen]="true" [coverRight]="detail() ? 476 : 0" (picked)="pickedId.set($event)" (cleared)="pickedId.set(null)">

        <aside class="pm-key" aria-label="Harvest key">
          <header class="pm-key-head">
            <span class="pm-key-icon"><app-icon name="wheat" [size]="18" /></span>
            <div>
              <h3>Harvest</h3>
              <p>{{ key().have }} of {{ key().all }} plots{{ key().top ? ' · up to ' + key().top + ' a plot' : '' }}</p>
            </div>
          </header>
          <div class="pm-switch" role="group" aria-label="Colour the plots by">
            <button type="button" [attr.aria-pressed]="metric() === 'ha'" (click)="setMetric('ha')">Yield/ha</button>
            <button type="button" [attr.aria-pressed]="metric() === 'plant'" (click)="setMetric('plant')">Yield/plant</button>
          </div>
          <ul class="pm-legend">
            @for (entry of key().legend; track entry.step) {
              <li role="button" tabindex="0" [class.on]="band() === entry.step" title="Pick out these plots on the map" (click)="pickBand(entry.step)" (keydown.enter)="pickBand(entry.step)"><i [style.background]="entry.colour"></i><span>{{ entry.label }}</span><b>{{ entry.count }}</b></li>
            }
            <li role="button" tabindex="0" [class.on]="band() === -1" title="Pick out these plots on the map" (click)="pickBand(-1)" (keydown.enter)="pickBand(-1)"><i class="none"></i><span>No data</span><b>{{ key().none.length }}</b></li>
          </ul>
          @if (key().none.length) {
            <p class="pm-cap">No data ({{ key().none.length }})</p>
            <div class="pm-chips">
              @for (plot of key().none; track plot.id) {
                <button type="button" (click)="pickedId.set(plot.id)">{{ plot.label }}</button>
              }
            </div>
          }
        </aside>

        @if (detail(); as d) {
          <aside class="pm-panel" aria-label="Plot details">
            <header class="pm-head">
              <div class="pm-name">
                <h3>{{ d.cell.plot }}</h3>
                <span class="pm-zone"><i [style.background]="d.colour"></i>Zone {{ d.cell.section ?? '–' }}{{ d.cell.zone ? ' · ' + d.cell.zone : '' }}</span>
              </div>
              <button type="button" class="pm-close" aria-label="Close" (click)="pickedId.set(null)"><app-icon name="x" [size]="15" /></button>
            </header>
            <div class="pm-body">
              @if (d.harvest) {
                <div class="pm-stats">
                  <div><span>Total</span><b>{{ d.total }}</b></div>
                  <div><span>Harvest days</span><b>{{ d.harvestDays }}</b></div>
                  <div><span>Avg / harvest day</span><b>{{ d.average }}</b></div>
                  <div><span>Std dev / harvest day</span><b>{{ d.deviation }}</b></div>
                  <div><span>Yield/ha</span><b>{{ d.perHa }}</b></div>
                  <div><span>Yield/plant</span><b>{{ d.perPlant }}</b></div>
                  <div><span>First</span><b>{{ d.first }}</b></div>
                  <div><span>Last</span><b>{{ d.last }}</b></div>
                </div>
                <app-harvest-area-chart heading="Harvest by day" [peaks]="true" [selectable]="true" [(picked)]="pickedSeries" [width]="440" [height]="230" [dayWidth]="dayWidth()" [days]="d.days" [series]="d.series" />
                <app-harvest-band-chart heading="Harvest spread (σ)" [width]="440" [height]="230" [points]="d.bandPoints" />
                <h4>Days</h4>
                <table class="pm-days">
                  <thead><tr><th>Date</th>@for (s of d.harvest.series; track s.label) {<th>{{ s.label }}</th>}<th>Total</th></tr></thead>
                  <tbody>
                    @for (row of d.rows; track row.iso) {
                      <tr><td>{{ row.date }}</td>@for (v of row.values; track $index) {<td>{{ v }}</td>}<td>{{ row.total }}</td></tr>
                    }
                  </tbody>
                </table>
              } @else {
                <p class="pm-none">No harvest recorded for this plot yet.</p>
                @if (d.cell.capacity) {
                  <p class="pm-none">Plant capacity: {{ d.cell.capacity }}</p>
                }
              }
            </div>
          </aside>
        }
        </app-mac-map-3d>
      </div>
    } @else {
      <p class="pm-empty">The Zones table has no plot outlines to draw a map from.</p>
    }
  `,
  styles: `
    :host { display: block; }
    .pm-box { position: relative; height: 560px; border-radius: 20px; overflow: hidden; background: #1c1c1e; box-shadow: 0 1px 2px rgba(16, 24, 40, 0.06), 0 8px 24px rgba(16, 24, 40, 0.08); }
    .pm-box app-mac-map-3d { position: absolute; inset: 0; }
    .pm-key { position: absolute; top: 12px; left: 12px; z-index: 1000; width: 240px; max-height: calc(100% - 78px); overflow-y: auto; padding: 12px 14px 14px; border-radius: 16px; background: rgba(255, 255, 255, 0.95); box-shadow: 0 10px 40px rgba(16, 24, 40, 0.25), 0 0 0 1px rgba(0, 0, 0, 0.05); }
    .pm-key-head { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
    .pm-key-head h3 { margin: 0; font-size: 0.9375rem; font-weight: 650; }
    .pm-key-head p { margin: 0; font-size: 0.75rem; color: var(--text-muted, #6b6b73); }
    .pm-key-icon { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; border-radius: 10px; background: rgba(0, 102, 217, 0.1); color: #0066d9; }
    .pm-switch { display: grid; grid-template-columns: 1fr 1fr; gap: 2px; padding: 2px; margin-bottom: 10px; border-radius: 10px; background: rgba(120, 120, 128, 0.12); }
    .pm-switch button { padding: 5px 6px; border: 0; border-radius: 8px; background: transparent; font: inherit; font-size: 0.75rem; font-weight: 600; color: var(--text-muted, #6b6b73); cursor: pointer; }
    .pm-switch button[aria-pressed='true'] { background: #fff; color: var(--text, #1d1d1f); box-shadow: 0 1px 3px rgba(0, 0, 0, 0.15); }
    .pm-legend { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 2px; }
    .pm-legend li { display: flex; align-items: center; gap: 8px; margin: 0 -6px; padding: 4px 6px; border-radius: 8px; font-size: 0.8125rem; cursor: pointer; }
    .pm-legend li:hover { background: rgba(120, 120, 128, 0.1); }
    .pm-legend li.on { background: rgba(0, 102, 217, 0.12); box-shadow: inset 0 0 0 1px #0066d9; }
    .pm-legend i { flex: none; width: 14px; height: 14px; border-radius: 4px; box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.15); }
    .pm-legend i.none { background: #fff; border: 1px dashed rgba(60, 60, 67, 0.45); box-shadow: none; }
    .pm-legend span { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .pm-legend b { font-weight: 600; font-variant-numeric: tabular-nums; }
    .pm-cap { margin: 12px 0 6px; font-size: 0.6875rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-muted, #6b6b73); }
    .pm-chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .pm-chips button { padding: 3px 9px; border: 1px solid rgba(60, 60, 67, 0.18); border-radius: 8px; background: #fff; font: inherit; font-size: 0.75rem; font-weight: 600; cursor: pointer; }
    .pm-chips button:hover { background: rgba(120, 120, 128, 0.1); }
    .pm-panel { position: absolute; top: 12px; right: 12px; bottom: 12px; z-index: 1100; width: min(460px, calc(100% - 24px)); display: flex; flex-direction: column; border-radius: 16px; background: #fff; box-shadow: 0 10px 40px rgba(16, 24, 40, 0.25), 0 0 0 1px rgba(0, 0, 0, 0.05); animation: pm-in 0.22s cubic-bezier(0.2, 0.8, 0.2, 1); }
    @keyframes pm-in { from { transform: translateX(24px); opacity: 0; } to { transform: none; opacity: 1; } }
    .pm-head { display: flex; align-items: flex-start; gap: 8px; padding: 16px 16px 8px 20px; }
    .pm-name { flex: 1; min-width: 0; }
    .pm-name h3 { margin: 0; font-size: 1.25rem; font-weight: 650; letter-spacing: -0.01em; }
    .pm-zone { display: inline-flex; align-items: center; gap: 6px; margin-top: 2px; font-size: 0.8125rem; color: var(--text-muted, #6b6b73); }
    .pm-zone i { width: 9px; height: 9px; border-radius: 50%; box-shadow: 0 0 0 3px rgba(0, 0, 0, 0.06); }
    .pm-close { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; border: 0; border-radius: 50%; background: rgba(120, 120, 128, 0.12); color: var(--text-muted, #6b6b73); cursor: pointer; }
    .pm-close:hover { background: rgba(120, 120, 128, 0.2); }
    .pm-body { flex: 1; min-height: 0; overflow-y: auto; padding: 4px 20px 20px; }
    .pm-stats { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin: 8px 0 14px; }
    .pm-stats div { padding: 8px 12px; border-radius: 12px; background: rgba(120, 120, 128, 0.08); }
    .pm-stats span { display: block; font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-muted, #8a8a93); }
    .pm-stats b { font-size: 0.9375rem; font-weight: 600; font-variant-numeric: tabular-nums; }
    .pm-body h4 { margin: 16px 0 6px; font-size: 0.8125rem; font-weight: 600; }
    .pm-days { width: 100%; border-collapse: collapse; font-size: 0.8125rem; font-variant-numeric: tabular-nums; }
    .pm-days th { text-align: right; padding: 4px 6px; font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-muted, #8a8a93); border-bottom: 1px solid rgba(120, 120, 128, 0.2); }
    .pm-days td { text-align: right; padding: 5px 6px; border-bottom: 1px solid rgba(120, 120, 128, 0.1); }
    .pm-days th:first-child, .pm-days td:first-child { text-align: left; }
    .pm-none, .pm-empty { margin: 12px 0; color: var(--text-muted, #6b6b73); font-size: 0.875rem; }
    .pm-empty { padding: 32px 0; text-align: center; }
  `,
})
export class HarvestPlotMap {
  /** The Zones table (the plots' outlines, row, zone number). */
  readonly zones = input.required<SheetWithRows | null>();
  /** The Harvest table, and what has been worked out of it. */
  readonly sheet = input.required<SheetWithRows>();
  readonly visuals = input.required<HarvestVisuals>();
  /** Each plot's actual area (m²) and plants planted, by plot name (lower case). */
  readonly sizes = input<Map<string, { area: number; plants: number }>>(new Map());
  readonly mac = input<{ latitude: number | null; longitude: number | null }>({ latitude: null, longitude: null });
  /** Day by day (a day's width in px) or null: all the days in the graph's width. */
  readonly dayWidth = input<number | null>(null);

  readonly pickedId = signal<string | null>(null);
  /** The series picked in the panel's graph legend (Unripe, Ripe): the totals and the spread follow it. None picked: all. */
  readonly pickedSeries = signal<ReadonlySet<string>>(new Set());

  private readonly layout = computed(() => buildZoneLayout(this.zones(), null, this.sheet()));
  private readonly cells = computed(() => new Map(this.layout().cells.map((cell) => [cell.id, cell])));

  /** What the plots are coloured by: yield per hectare (kg/ha) or per plant (kg/plant). */
  readonly metric = signal<'ha' | 'plant'>('ha');
  /** A band of the key picked out on the map (its step 0–4, or -1 for the plots with no data); null: all. */
  readonly band = signal<number | null>(null);

  setMetric(value: 'ha' | 'plant') {
    this.metric.set(value);
    this.band.set(null);
  }

  pickBand(step: number) {
    this.band.update((now) => (now === step ? null : step));
  }

  /**
   * Each plot's yield by the metric: Yield/ha = harvest × 10 000 ÷ actual area (m²), Yield/plant = harvest ÷ plants planted. A plot with no
   * harvest, or none of what it is divided by, has no data. The values are cut into five steps from the lowest to the highest, as the Zone Map's key.
   */
  readonly scale = computed(() => {
    const per = this.metric() === 'ha';
    const plots = this.visuals().plots;
    const sizes = this.sizes();
    const cells = this.layout().cells.filter((cell) => cell.usage === 'normal' && cell.outline.length >= 3);
    const value = new Map<string, number>();
    for (const cell of cells) {
      const harvest = plots.get(plotKey(cell.plot));
      const size = sizes.get(plotKey(cell.plot));
      if (!harvest || !size) continue;
      const divisor = per ? size.area : size.plants;
      if (divisor > 0) value.set(cell.id, per ? (harvest.total * 10_000) / divisor : harvest.total / divisor);
    }
    const all = [...value.values()];
    const low = all.length ? Math.min(...all) : 0;
    const high = all.length ? Math.max(...all) : 0;
    const steps = high > low ? 5 : 1;
    const stepOf = (v: number) => (steps === 1 ? 0 : Math.min(steps - 1, Math.floor(((v - low) / (high - low)) * steps)));
    const say = (v: number) => (per ? `${Math.round(v).toLocaleString('en-GB')} kg/ha` : `${(+v.toFixed(2)).toLocaleString('en-GB')} kg/plant`);
    const colourOf = (step: number) => shadeOf(HARVEST_RED, steps > 1 ? step / (steps - 1) : 1);
    const legend = Array.from({ length: steps }, (_, step) => ({
      step,
      label: `from ${say(low + ((high - low) * step) / steps)}`,
      colour: colourOf(step),
      count: all.filter((v) => stepOf(v) === step).length,
    }));
    return { cells, value, stepOf, colourOf, say, legend, high: all.length ? say(high) : '' };
  });

  /** What the key says: the plots with a value, the plots in use with none (each a click away). */
  readonly key = computed(() => {
    const s = this.scale();
    return { all: s.cells.length, have: s.value.size, top: s.high, legend: s.legend, none: s.cells.filter((cell) => !s.value.has(cell.id)) };
  });

  /**
   * Every plot in use, as the other 3D maps draw them. A plot with a yield is in its step's red (darker the more it gave), its yield told when it
   * is pointed at; one with no data has no colour: only its outline and name on the satellite. A step picked in the key stands out, the rest go pale.
   */
  readonly shapes = computed<MapShape[]>(() => {
    const s = this.scale();
    const band = this.band();
    return s.cells.map((cell): MapShape => {
      const v = s.value.get(cell.id);
      const group = cell.section !== null ? { group: `Zone ${cell.section}`, groupColor: sectionPalette(cell.section).border, groupText: sectionPalette(cell.section).text } : {};
      if (v === undefined) {
        return { id: cell.id, points: cell.outline, label: cell.plot, fill: '#ffffff', stroke: band === -1 ? '#ffffff' : 'rgba(255, 255, 255, 0.75)', bare: band !== -1, ...group };
      }
      const step = s.stepOf(v);
      const out = band !== null && band !== step;
      return { id: cell.id, points: cell.outline, label: cell.plot, fill: out ? pale(s.colourOf(step)) : s.colourOf(step), stroke: s.colourOf(Math.min(s.legend.length - 1, step + 1)), hint: s.say(v), ...group };
    });
  });
  readonly centre = computed(() => mapCentre(this.mac(), this.shapes()));

  /** The plot picked: where it is, and what it harvested (trimmed to its own days, a day either side). */
  readonly detail = computed(() => {
    const cell: ZoneCell | undefined = this.cells().get(this.pickedId() ?? '');
    if (!cell) return null;
    const v = this.visuals();
    const harvest = v.plots.get(plotKey(cell.plot)) ?? null;
    const colour = sectionPalette(cell.section).bg;
    if (!harvest) return { cell, colour, harvest: null, total: '', harvestDays: 0, perHa: '', perPlant: '', average: '', deviation: '', first: '', last: '', days: [] as string[], series: [] as AreaSeries[], rows: [] as { iso: string; date: string; values: string[]; total: string }[], bandPoints: [] as BandPoint[] };
    const on = v.days.map((_, i) => i).filter((i) => harvest.series.some((item) => item.values[i] > 0));
    const from = Math.max(0, (on[0] ?? 0) - 1);
    const to = Math.min(v.days.length, (on[on.length - 1] ?? 0) + 2);
    const series: AreaSeries[] = harvest.series.map((item) => ({
      label: item.label,
      colour: item.label === 'Ripe' ? RIPE_COLOR : item.label === 'Unripe' ? UNRIPE_COLOR : colour,
      values: item.values.slice(from, to),
      peak: true,
    }));
    const rows = [...on].reverse().map((i) => ({
      iso: v.days[i],
      date: new Date(Date.UTC(+v.days[i].slice(0, 4), +v.days[i].slice(5, 7) - 1, +v.days[i].slice(8, 10))).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }),
      values: harvest.series.map((item) => `${+item.values[i].toFixed(1)}`),
      total: `${+harvest.series.reduce((n, item) => n + item.values[i], 0).toFixed(1)}`,
    }));
    // The numbers follow the series picked in the graph's legend (all when none, or none of them is in this plot).
    const chosen = harvest.series.filter((item) => this.pickedSeries().has(item.label));
    const counted = chosen.length ? chosen : harvest.series;
    const counting = v.days.map((_, i) => i).filter((i) => counted.some((item) => item.values[i] > 0));
    // Per harvest day (the days nothing was harvested are left out): the mean of each day's total, and how far the days spread from it (sample σ, as STDEV.S).
    const dayTotals = counting.map((i) => counted.reduce((n, item) => n + item.values[i], 0));
    const stats = bandStats(dayTotals);
    const bandPoints: BandPoint[] = counting.map((i, k) => ({ label: `${+v.days[i].slice(8, 10)} ${MONTHS[+v.days[i].slice(5, 7) - 1]}`, value: dayTotals[k] }));
    // Yield/ha = harvest × 10 000 ÷ actual area (m²); yield/plant = harvest ÷ plants planted (the harvest of the series picked, like the boxes beside it).
    const harvested = dayTotals.reduce((a, b) => a + b, 0);
    const size = this.sizes().get(plotKey(cell.plot));
    return {
      cell, colour, harvest, bandPoints,
      perHa: size && size.area > 0 ? `${(+((harvested * 10_000) / size.area).toFixed(0)).toLocaleString('en-GB')} kg/ha` : '–',
      perPlant: size && size.plants > 0 ? `${+(harvested / size.plants).toFixed(2)} kg/plant` : '–', days: v.days.slice(from, to), series, rows,
      total: kg(dayTotals.reduce((a, b) => a + b, 0)),
      harvestDays: counting.length,
      average: counting.length ? kg(stats.mean) : '–',
      deviation: dayTotals.length > 1 ? kg(stats.sd) : '–',
      first: counting.length ? dateText(v.days[counting[0]]) : '–',
      last: counting.length ? dateText(v.days[counting[counting.length - 1]]) : '–',
    };
  });
}
