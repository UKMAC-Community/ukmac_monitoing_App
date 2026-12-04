import { ChangeDetectionStrategy, Component, ViewEncapsulation, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { WorkbookStore } from '@core/workbook-store';
import { sectionPalette } from '@shared/map/zone-layout';
import { Icon } from '@shared/ui/icon';
import { SegmentedThumb } from '@shared/ui/segmented-thumb';
import { harvestVisuals, plotSizes } from './harvest-visuals';
import { HarvestAreaChart, type AreaSeries } from './harvest-area-chart';
import { HarvestPlotMap } from './harvest-plot-map';
import { RIPE_COLOR, UNRIPE_COLOR } from './dashboard-model';

/**
 * Harvest's More visualization page: every zone number together by day, then one chart for each zone number
 * (the date along the bottom, its unripe and ripe kilos stacked).
 */
@Component({
  selector: 'app-harvest-visualization-page',
  imports: [RouterLink, Icon, HarvestAreaChart, HarvestPlotMap, SegmentedThumb],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  template: `
    @if (sheet(); as sheet) {
      <div class="hv-wrap">
        <!-- As a table page's bar (the same glass in the soft theme): it stays at the top while the charts scroll up under it. -->
        <header class="sheet-head hv-head">
          <a class="page-back-icon" [routerLink]="['/mac', sheet.macId, 'table', sheet.sheetId]" [title]="'Back to ' + sheet.title" aria-label="Back"><app-icon name="arrow-left" [size]="16" /></a>
          <div class="hv-title">
            <h1>More visualization</h1>
            <span class="muted">· {{ sheet.title }}</span>
          </div>
          @if (visuals()?.days?.length) {
            <div class="hv-actions">
              @if (view() === 'days') {
                <label class="hv-space" title="How wide each day is">
                  <span class="hv-bar-label">Day width</span>
                  <input type="range" min="20" max="90" step="2" [value]="spacing()" (input)="spacing.set(+$any($event.target).value)" aria-label="Space of a day" />
                  <span class="hv-space-n">{{ spacing() }}px</span>
                </label>
              }
              <span class="hv-bar-label">View</span>
              <div class="segmented is-sm" role="group" aria-label="Show the days as" [title]="view() === 'days' ? 'Scroll sideways to move along the days' : 'Every day in one view'">
                <button type="button" class="segment" [attr.aria-pressed]="view() === 'all'" (click)="view.set('all')">All</button>
                <button type="button" class="segment" [attr.aria-pressed]="view() === 'days'" (click)="view.set('days')">Day by day</button>
              </div>
            </div>
          }
        </header>

      <div class="hv-scroll">
        @if (visuals(); as v) {
          @if (v.days.length) {
            <section class="hv-block">
              <h2 class="hv-h">All zones together</h2>
              <p class="hv-hint">Harvest yield (kg) by day, a line for each zone number in its Zone Map colour.</p>
              <article class="tile hv-wide"><app-harvest-area-chart heading="All zones" [selectable]="true" [totals]="false" [dots]="false" [width]="1100" [height]="300" [dayWidth]="dayWidth()" [days]="v.days" [series]="allSeries()" /></article>
            </section>
            <section class="hv-block">
              <h2 class="hv-h">Plot map</h2>
              <p class="hv-hint">Every plot in 3D on the satellite, coloured by its Yield/ha or Yield/plant (switch it in the key, darker red is more). A plot with no data has no colour. Click a plot to see its harvest.</p>
              <app-harvest-plot-map [zones]="zonesSheet()" [sheet]="sheet" [visuals]="v" [sizes]="sizes()" [mac]="store.mac() ?? { latitude: null, longitude: null }" [dayWidth]="dayWidth()" />
            </section>
            <section class="hv-block">
              <h2 class="hv-h">Each zone</h2>
              <p class="hv-hint">{{ view() === 'days' ? 'Each zone from its first harvest day to its last. Hover a day for the numbers.' : 'Unripe and ripe kilos by day. Hover a day for the numbers.' }}</p>
              <div class="hv-grid">
                @for (zone of zones(); track zone.number) {
                  <article class="tile hv-tile">
                    <app-harvest-area-chart [heading]="'Zone ' + zone.number" [swatch]="colour(zone.number)" [dayWidth]="dayWidth()" [days]="zone.days" [series]="zoneSeries(zone.series)" />
                  </article>
                }
              </div>
            </section>
          } @else {
            <p class="hv-empty">No harvest with a zone number yet.</p>
          }
        } @else {
          <p class="hv-empty">This table needs Date harvest, Zone number and the yield columns to draw these.</p>
        }
      </div>
      </div>
    }
  `,
  styles: `
    /* As every routed page (styles.css): it fills the space under the top bar; the bar stays, the charts scroll. */
    app-harvest-visualization-page { display: flex; flex-direction: column; flex: 1; min-height: 0; }
    .hv-wrap { display: flex; flex-direction: column; flex: 1; min-height: 0; }
    .hv-head { display: flex; align-items: center; gap: 12px; padding: 10px 20px; background: var(--surface-solid); border-bottom: var(--hairline) solid var(--border); }
    .hv-title { display: flex; align-items: baseline; gap: 6px; min-width: 0; flex: 1; }
    .hv-title h1 { margin: 0; font-size: 1rem; font-weight: 600; line-height: 1.25; white-space: nowrap; }
    .hv-title .muted { font-size: 0.9375rem; line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .hv-actions { display: flex; align-items: center; gap: 10px; flex: none; }
    .hv-space { display: flex; align-items: center; gap: 8px; margin-right: 8px; }
    .hv-space input[type='range'] { width: 120px; accent-color: var(--accent, #0066d9); cursor: pointer; }
    .hv-space-n { min-width: 34px; font-size: 0.8125rem; color: var(--text-muted); font-variant-numeric: tabular-nums; }
    .hv-bar-label { font-size: 0.75rem; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-muted); }
    .hv-scroll { flex: 1; min-height: 0; overflow: auto; padding: 24px 30px 96px; display: flex; flex-direction: column; gap: 20px; }
    /* The soft theme's glass bar (styles/soft.css, set for .sheet-head) sits over the page: the charts scroll up under it and are blurred through it. */
    :root[data-style='soft'] app-harvest-visualization-page .hv-head { --head-h: 58px; min-height: var(--head-h); box-sizing: border-box; margin-bottom: calc(-1 * (var(--head-h) + 8px)); }
    :root[data-style='soft'] app-harvest-visualization-page .hv-scroll { padding-top: calc(58px + 8px + 14px); clip-path: inset(8px 0 0 0); }
    .hv-h { margin: 0; font-size: 1rem; font-weight: 600; }
    .hv-hint { margin: 2px 0 12px; font-size: 0.8125rem; color: var(--text-muted); }
    .hv-wide, .hv-tile { padding: 18px 20px 12px; border-radius: 20px; background: #fff; border: 1px solid rgba(60, 60, 67, 0.08); box-shadow: 0 1px 2px rgba(16, 24, 40, 0.04), 0 8px 24px rgba(16, 24, 40, 0.04); }
    .hv-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(480px, 1fr)); gap: 14px; }
    .hv-empty { padding: 32px 0; text-align: center; color: var(--text-muted); }
  `,
})
export class HarvestVisualizationPage {
  readonly sheetId = input.required<string>();
  readonly store = inject(WorkbookStore);

  /** All the days in one view, or day by day: each day its own width, the chart scrolling sideways. */
  readonly view = signal<'all' | 'days'>('all');
  /** How wide a day is in Day by day (px): set with the slider in the bar. */
  readonly spacing = signal(36);
  readonly dayWidth = computed(() => (this.view() === 'days' ? this.spacing() : null));

  /**
   * Each zone's chart: all the days in the view of All; day by day, only from its first harvest day to its last (a day either side),
   * so there are no months of empty days to scroll over before the harvest.
   */
  readonly zones = computed(() => {
    const v = this.visuals();
    if (!v) return [];
    return v.zones.map((zone) => {
      if (this.view() === 'all') return { number: zone.number, total: zone.total, days: v.days, series: zone.series };
      const harvested = v.days.map((_, i) => i).filter((i) => zone.series.some((item) => item.values[i] > 0));
      if (!harvested.length) return { number: zone.number, total: zone.total, days: v.days, series: zone.series };
      const from = Math.max(0, harvested[0] - 1);
      const to = Math.min(v.days.length, harvested[harvested.length - 1] + 2);
      return { number: zone.number, total: zone.total, days: v.days.slice(from, to), series: zone.series.map((item) => ({ ...item, values: item.values.slice(from, to) })) };
    });
  });

  /** The Zones table: where the plots are. */
  readonly zonesSheet = computed(() => this.store.sheets().find((item) => item.templateKey === 'zones') ?? null);

  readonly sheet = computed(() => this.store.sheet(Number(this.sheetId())));
  readonly visuals = computed(() => {
    const sheet = this.sheet();
    return sheet ? harvestVisuals(this.store.formulas(), sheet) : null;
  });

  /** Each plot's area and plants, for the plot panel's yield/ha and yield/plant. */
  readonly sizes = computed(() => plotSizes(this.store.formulas(), this.store.sheets()));

  colour(number: number) {
    return sectionPalette(number).bg;
  }

  /** Each zone number a line in its colour from the Zone Map. */
  readonly allSeries = computed<AreaSeries[]>(() => (this.visuals()?.all ?? []).map((zone) => ({ label: zone.label, colour: sectionPalette(zone.number).bg, values: zone.values })));

  /** A zone's own chart: the unripe kilos in green (each written over its point), the ripe in red. */
  zoneSeries(series: { label: string; values: number[] }[]): AreaSeries[] {
    return series.map((item, index) => ({ label: item.label, colour: item.label === 'Ripe' ? RIPE_COLOR : item.label === 'Unripe' ? UNRIPE_COLOR : sectionPalette(index + 1).bg, values: item.values, peak: true }));
  }
}
