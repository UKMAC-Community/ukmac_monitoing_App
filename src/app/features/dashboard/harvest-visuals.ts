import type { Column, SheetWithRows } from '@core/models';
import type { WorkbookFormulas } from '@shared/formula/sheet-formulas';
import { columnValues, groupRows, reduceValues } from './dashboard-model';

/** One zone number's harvest by day: its unripe and its ripe kilos on each day it harvested. */
export interface ZoneHarvest {
  number: number;
  /** Unripe, then Ripe (as the farm's own chart draws them): a kilo count for each of `HarvestVisuals.days`, 0 on a day it did not harvest. */
  series: { label: string; values: number[] }[];
  /** Everything the zone gave (kg). */
  total: number;
}

/** One plot's harvest by day (the same days as `HarvestVisuals.days`): unripe then ripe kilos, or the yield alone when the table has no such columns. */
export interface PlotHarvest {
  series: { label: string; values: number[] }[];
  total: number;
}

/** A plot's name as a key to find it by (case and spaces left out). */
export const plotKey = (value: unknown) => String(value ?? '').trim().toLowerCase();

export interface HarvestVisuals {
  /** Each plot that was harvested (by `plotKey`) and what it gave on each day. */
  plots: Map<string, PlotHarvest>;
  /** Every day from the first harvest to the last (yyyy-mm-dd), the days nothing was harvested too. */
  days: string[];
  /** Every zone number on each of those days (kg): one series per zone number. */
  all: { label: string; number: number; values: number[] }[];
  /** Every zone number, 1 → 10 (more if the table has them): one that did not harvest is flat at 0. */
  zones: ZoneHarvest[];
}

const column = (sheet: SheetWithRows, name: string): Column | undefined => sheet.columns.find((item) => item.name.trim().toLowerCase() === name);

/**
 * The two "More visualization" views of the Harvest table: every zone number together by day, and one chart per zone number
 * (date on the bottom, the unripe and the ripe kilos stacked). Days with no harvest are left out. Null: the table lacks a column they need.
 */
export function harvestVisuals(formulas: WorkbookFormulas, sheet: SheetWithRows): HarvestVisuals | null {
  const date = column(sheet, 'date harvest');
  const zone = column(sheet, 'zone number');
  const unripe = column(sheet, 'unripe yield');
  const ripe = column(sheet, 'ripe yield');
  const total = column(sheet, 'harvest yield');
  if (!date || !zone || !((unripe && ripe) || total)) return null;

  const days = (groupRows(formulas, sheet, date.key, 'value') ?? []).filter((group) => group.key !== '￿');
  const zoneOf = columnValues(formulas, sheet, zone.key) ?? [];
  const kilos = (col: Column | undefined) => columnValues(formulas, sheet, col?.key ?? '') ?? [];
  const [unripeKg, ripeKg, totalKg] = [kilos(unripe), kilos(ripe), kilos(total)];
  const sum = (values: ReturnType<typeof kilos>, rows: number[]) => reduceValues(rows.map((index) => values[index]), 'sum') ?? 0;
  // The yield column when the table has it, else the two fruit's kilos added.
  const yieldOf = (rows: number[]) => (total ? sum(totalKg, rows) : sum(unripeKg, rows) + sum(ripeKg, rows));

  // Zones 1 to 10 always, a zone with no harvest an empty chart (and any higher number the table has).
  const seen = zoneOf.map((value) => Number(String(value ?? '').trim())).filter((value) => Number.isInteger(value) && value > 0);
  const numbers = Array.from({ length: Math.max(10, ...seen) }, (_, i) => i + 1);
  const inZone = (rows: number[], number: number) => rows.filter((index) => Number(String(zoneOf[index] ?? '').trim()) === number);

  // Every day from the first harvest to the last, so the lines fall to 0 on the days between.
  const harvestDays = days.map((day) => day.key).filter((key) => /^\d{4}-\d{2}-\d{2}$/.test(key));
  const axis: string[] = [];
  if (harvestDays.length) {
    const [first, last] = [harvestDays[0], harvestDays[harvestDays.length - 1]];
    const at = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
    for (let t = at(first); t <= at(last); t += 86_400_000) axis.push(new Date(t).toISOString().slice(0, 10));
  }
  const rowsOn = new Map(days.map((day) => [day.key, day.rows]));
  const perDay = (number: number, kind: 'unripe' | 'ripe' | 'yield') =>
    axis.map((iso) => {
      const rows = inZone(rowsOn.get(iso) ?? [], number);
      return kind === 'unripe' ? sum(unripeKg, rows) : kind === 'ripe' ? sum(ripeKg, rows) : yieldOf(rows);
    });

  const all = numbers.map((number) => ({ label: `Zone ${number}`, number, values: perDay(number, 'yield') }));
  const zones: ZoneHarvest[] = numbers.map((number) => ({
    number,
    series: unripe && ripe
      ? [{ label: 'Unripe', values: perDay(number, 'unripe') }, { label: 'Ripe', values: perDay(number, 'ripe') }]
      : [{ label: 'Harvest yield', values: perDay(number, 'yield') }],
    total: perDay(number, 'yield').reduce((n, kg) => n + kg, 0),
  }));

  // Each plot's own days, for the satellite map.
  const plotCol = column(sheet, 'zone plot');
  const plotOf = plotCol ? (columnValues(formulas, sheet, plotCol.key) ?? []) : [];
  const byPlot = new Map<string, Map<string, number[]>>();
  for (const day of days) {
    for (const index of day.rows) {
      const key = plotKey(plotOf[index]);
      if (!key) continue;
      const perDay = byPlot.get(key) ?? new Map<string, number[]>();
      perDay.set(day.key, [...(perDay.get(day.key) ?? []), index]);
      byPlot.set(key, perDay);
    }
  }
  const plots = new Map<string, PlotHarvest>();
  for (const [key, perDay] of byPlot) {
    const each = (kind: 'unripe' | 'ripe' | 'yield') =>
      axis.map((iso) => {
        const rows = perDay.get(iso) ?? [];
        return kind === 'unripe' ? sum(unripeKg, rows) : kind === 'ripe' ? sum(ripeKg, rows) : yieldOf(rows);
      });
    plots.set(key, {
      series: unripe && ripe ? [{ label: 'Unripe', values: each('unripe') }, { label: 'Ripe', values: each('ripe') }] : [{ label: 'Harvest yield', values: each('yield') }],
      total: each('yield').reduce((n, kg) => n + kg, 0),
    });
  }

  return { days: axis, all, zones, plots };
}

/** Each plot's actual area (m², Zone Measurement) and plants planted (Zone Records), by `plotKey`. */
export function plotSizes(formulas: WorkbookFormulas, sheets: SheetWithRows[]): Map<string, { area: number; plants: number }> {
  const of = (key: string) => sheets.find((sheet) => sheet.templateKey === key);
  const read = (sheet: SheetWithRows | undefined, name: (item: string) => boolean) => {
    const col = sheet?.columns.find((item) => name(item.name.trim().toLowerCase()));
    return sheet && col ? (columnValues(formulas, sheet, col.key) ?? []) : [];
  };
  const sizes = new Map<string, { area: number; plants: number }>();
  const add = (sheet: SheetWithRows | undefined, amount: (n: string) => boolean, into: 'area' | 'plants') => {
    const [plots, amounts] = [read(sheet, (n) => n === 'zone plot'), read(sheet, amount)];
    plots.forEach((plot, i) => {
      const key = plotKey(plot);
      const value = Number(amounts[i]);
      if (!key || !Number.isFinite(value)) return;
      const now = sizes.get(key) ?? { area: 0, plants: 0 };
      now[into] += value;
      sizes.set(key, now);
    });
  };
  add(of('zone-measurement'), (n) => n.startsWith('actual area'), 'area');
  add(of('zone-records'), (n) => n === 'plant count', 'plants');
  return sizes;
}
