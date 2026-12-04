import type { Cells, Column } from '@core/models';
import { WorkbookFormulas } from '@shared/formula/sheet-formulas';
import harvestColumns from '@shared/sheet/fixtures/harvest-columns.json';
import { makeSheet } from '@shared/testing/test-helpers';
import { harvestVisuals } from './harvest-visuals';

const harvest = harvestColumns as Column[];
const key = (name: string) => harvest.find((column) => column.name === name)!.key;

// Zone number is looked up from the Zones table by plot.
const zoneColumns: Column[] = [
  { key: 'z1', name: 'Plot', type: 'text', required: false },
  { key: 'z2', name: 'Zone number', type: 'text', required: false },
];
const zoneSheet = makeSheet(9, 'Zones', zoneColumns, ['1', '2', '10'].map((n) => ({ z1: `P${n}`, z2: n })), 'zones');

// Ripe yield and Unripe yield are worked out from Chili type and Harvest yield, so a day's two kinds are two rows.
function row(zone: string, date: string, unripe: number, ripe: number): Cells[] {
  const pick = (type: string, kg: number): Cells => ({ [key('Zone plot')]: `P${zone}`, [key('Chili type')]: type, [key('Date harvest')]: date, [key('Harvest yield')]: String(kg) });
  return [pick('unripe', unripe), pick('ripe', ripe)];
}

describe('Harvest: More visualization', () => {
  const sheet = makeSheet(1, 'Harvest', harvest, [...row('2', '2026-07-01', 1, 4), ...row('10', '2026-07-01', 2, 3), ...row('2', '2026-07-03', 0.5, 1.5), ...row('1', '2026-07-03', 6, 2)], 'harvest');
  const visuals = harvestVisuals(new WorkbookFormulas([zoneSheet, sheet], '2026-11-10'), sheet)!;

  it('has a chart for every zone number 1 to 10, the ones that did not harvest flat at 0', () => {
    expect(visuals.zones.map((zone) => zone.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const three = visuals.zones.find((zone) => zone.number === 3)!;
    expect(three.total).toBe(0);
    expect(three.series.every((series) => series.values.every((value) => value === 0))).toBe(true);
  });

  it('runs every day from the first harvest to the last, the days between included', () => {
    expect(visuals.days).toEqual(['2026-07-01', '2026-07-02', '2026-07-03']);
  });

  it('draws each zone as unripe then ripe on every day, 0 where it did not harvest', () => {
    const two = visuals.zones.find((zone) => zone.number === 2)!;
    expect(two.series.map((series) => series.label)).toEqual(['Unripe', 'Ripe']);
    expect(two.series[0].values).toEqual([1, 0, 0.5]);
    expect(two.series[1].values).toEqual([4, 0, 1.5]);
    expect(two.total).toBe(7);
  });

  it('gives each zone number a line of its total on the same days in the combined chart', () => {
    expect(visuals.all).toHaveLength(10);
    expect(visuals.all.slice(0, 2).map((series) => series.label)).toEqual(['Zone 1', 'Zone 2']);
    expect(visuals.all[1].values).toEqual([5, 0, 2]);
    expect(visuals.all[0].values).toEqual([0, 0, 8]);
  });

  it('has each harvested plot by day, for the map', () => {
    const plot = visuals.plots.get('p2')!;
    expect(plot.series.map((series) => series.label)).toEqual(['Unripe', 'Ripe']);
    expect(plot.series[0].values).toEqual([1, 0, 0.5]);
    expect(plot.series[1].values).toEqual([4, 0, 1.5]);
    expect(plot.total).toBe(7);
    expect(visuals.plots.has('p3')).toBe(false);
  });

  it('is null for a table without the harvest columns', () => {
    const plain = makeSheet(2, 'Other', [{ key: 'a', name: 'A', type: 'text', required: false }], [], 'harvest');
    expect(harvestVisuals(new WorkbookFormulas([plain], '2026-11-10'), plain)).toBeNull();
  });
});
