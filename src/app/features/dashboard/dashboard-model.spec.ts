import { WorkbookFormulas } from '@shared/formula/sheet-formulas';
import { makeSheet, qaQcColumns } from '@shared/testing/test-helpers';
import { chartPoints, type CrossFilter, dashboardOf, filteredSheet, groupRows, kpiValue, reduceValues, summaryResult, suggestedDashboard } from './dashboard-model';

const zones = makeSheet(1, 'Zones', [
  { key: 'c1', name: 'Zone', type: 'text' },
  { key: 'c2', name: 'Plot', type: 'text' },
], [{ c1: 'A', c2: 'A1' }, { c1: 'A', c2: 'A2' }, { c1: 'B', c2: 'B1' }]);

const qc = makeSheet(
  2,
  'QA/QC Management',
  qaQcColumns(),
  [
    { c1: '2026-06-01', c2: 'A1', c9: '18' },
    { c1: '2026-06-20', c2: 'A2', c9: '20' },
    { c1: '2026-07-02', c2: 'A1', c9: '16' },
    { c2: 'B1' },
  ],
  'qa-qc-management',
);
const formulas = new WorkbookFormulas([zones, qc], '2026-11-03');

describe('reduceValues', () => {
  it('works a column out as Power BI cards do', () => {
    const values = [3, '4', '1,000', null, '', 'x'];
    expect(reduceValues(values, 'count')).toBe(6);
    expect(reduceValues(values, 'count_values')).toBe(4);
    expect(reduceValues(values, 'sum')).toBe(1007);
    expect(reduceValues(values, 'average')).toBeCloseTo(335.67, 2);
    expect(reduceValues(values, 'max')).toBe(1000);
    expect(reduceValues(['A', 'a ', 'B'], 'distinct')).toBe(2);
    expect(reduceValues([], 'average')).toBeNull();
  });
});

describe('the QA/QC suggested dashboard', () => {
  const board = suggestedDashboard(qc);

  it("finds the template's columns: live plants of stage 2, zones", () => {
    const live = board.kpis.find((kpi) => kpi.title.startsWith('Live plants (of 20)'))!;
    expect(live.column).toBe('c9');
    expect(live.goal).toBe(18);
    expect(kpiValue(formulas, qc, live)).toBe(18);
    const zonesChecked = board.kpis.find((kpi) => kpi.title === 'Zones checked')!;
    expect(kpiValue(formulas, qc, zonesChecked)).toBe(3);
    // Dead plant is a formula: 20 − live, summed.
    const dead = board.kpis.find((kpi) => kpi.title === 'Dead plants')!;
    expect(kpiValue(formulas, qc, dead)).toBe(6);
  });

  it('has no By zone table (the zone chart and the cards say it)', () => {
    expect(board.summaries).toEqual([]);
    expect(board.kpis.some((kpi) => kpi.title === 'Live plants by zone')).toBe(true);
  });

  it('keeps the same ids each time (it is made again on every change)', () => {
    expect(dashboardOf(qc).dashboard.kpis.map((kpi) => kpi.id)).toEqual(dashboardOf(qc).dashboard.kpis.map((kpi) => kpi.id));
  });
});

describe('charts', () => {
  it("groups a date column by month, in order, blanks last", () => {
    const groups = groupRows(formulas, qc, 'c1', 'month')!;
    expect(groups.map((group) => `${group.label}:${group.rows.length}`)).toEqual(['Jun 2026:2', 'Jul 2026:1', '(blank):1']);
    const points = chartPoints(formulas, qc, {
      id: 'x', title: '', column: 'c9', aggregate: 'sum', visual: 'line', groupBy: 'c1', groupPart: 'month',
      goal: null, higherIsBetter: true, decimals: null,
    });
    expect(points).toEqual([
      { key: '2026-06', label: 'Jun 2026', value: 38 },
      { key: '2026-07', label: 'Jul 2026', value: 16 },
      { key: '\uFFFF', label: '(blank)', value: 0 },
    ]);
  });

  it('suggests rows counted and numbers added up for a table of its own', () => {
    const own = makeSheet(3, 'Harvest log', [
      { key: 'c1', name: 'Date', type: 'date' },
      { key: 'c2', name: 'Picker', type: 'choice', options: ['Sok', 'Dara'] },
      { key: 'c3', name: 'Kg', type: 'number' },
    ], [{ c1: '2026-08-01', c2: 'Sok', c3: '12' }]);
    const board = suggestedDashboard(own);
    expect(board.kpis.map((kpi) => `${kpi.title}:${kpi.visual}`)).toEqual(['Rows:card', 'Kg:card', 'Kg by month:column', 'Kg by Picker:bar']);
    expect(board.summaries[0].title).toBe('By Picker');
  });
});

describe('cross-filter (a click on a group)', () => {
  const on = (keys: string[], column = 'c1', part: CrossFilter['part'] = 'month'): CrossFilter => ({
    sheetId: qc.sheetId, source: 'chart', column, part, keys, labels: keys, name: 'Date',
  });
  const sum = { id: 'x', title: '', column: 'c9', aggregate: 'sum', visual: 'card', groupBy: '', groupPart: 'value', goal: null, higherIsBetter: true, decimals: null } as const;

  it('keeps only the rows of the group clicked, as the other visuals work them out', () => {
    expect(filteredSheet(formulas, qc, on(['2026-06'])).rows.length).toBe(2);
    expect(kpiValue(formulas, filteredSheet(formulas, qc, on(['2026-06'])), sum)).toBe(38);
    expect(kpiValue(formulas, filteredSheet(formulas, qc, on(['2026-07'])), sum)).toBe(16);
  });

  it('keeps the groups of every one clicked, and the blank group by its key', () => {
    expect(kpiValue(formulas, filteredSheet(formulas, qc, on(['2026-06', '2026-07'])), sum)).toBe(54);
    expect(filteredSheet(formulas, qc, on(['\uFFFF'])).rows.length).toBe(1);
  });

  it('leaves the table alone with no filter, one of another table, or a column that is gone', () => {
    expect(filteredSheet(formulas, qc, null)).toBe(qc);
    expect(filteredSheet(formulas, qc, { ...on(['2026-06']), sheetId: 99 })).toBe(qc);
    expect(filteredSheet(formulas, qc, on(['2026-06'], 'nope'))).toBe(qc);
  });

  it('gives each summary row its group key', () => {
    const summary = { id: 's', title: 'By zone', groupBy: 'c2', groupPart: 'value' as const, measures: [{ column: '', aggregate: 'count' as const }] };
    expect(summaryResult(formulas, qc, summary)!.rows.every((row) => typeof row.key === 'string')).toBe(true);
  });
});

describe('the Zones dashboard: plant capacity', () => {
  const cols = [
    { key: 'c1', name: 'Zone', type: 'text' as const },
    { key: 'c2', name: 'Plot', type: 'text' as const },
    { key: 'c3', name: 'Plant capacity', type: 'number' as const },
  ];
  const titles = (sheetRows: Record<string, string>[]) => {
    const board = suggestedDashboard(makeSheet(1, 'Zones', cols, sheetRows, 'zones'));
    return { kpis: board.kpis.map((kpi) => kpi.title), measures: board.summaries[0].measures.map((item) => item.label) };
  };

  it('leaves it out while no zone has a capacity (it would be zeros over a flat chart)', () => {
    const shown = titles([{ c1: 'A', c2: 'A1', c3: '0' }, { c1: 'B', c2: 'B1' }]);
    expect(shown.kpis).toEqual(['Zones', 'Plots']);
    expect(shown.measures).toEqual(['Plots']);
  });

  it('shows it, as a card, a chart and a column, once some zone has one', () => {
    const shown = titles([{ c1: 'A', c2: 'A1', c3: '1,200' }, { c1: 'B', c2: 'B1' }]);
    expect(shown.kpis).toEqual(['Zones', 'Plots', 'Plant capacity', 'Plant capacity by zone']);
    expect(shown.measures).toEqual(['Plots', 'Plant capacity']);
  });
});

describe('the Batch dashboard', () => {
  it('draws the batches by variety as columns, as Nursery Progress draws its batches, with no switch to a donut or a pie', () => {
    const cols = [
      { key: 'c1', name: 'Batch number', type: 'text' as const },
      { key: 'c2', name: 'Variety name', type: 'text' as const },
    ];
    const board = suggestedDashboard(makeSheet(1, 'Batch', cols, [{ c1: 'B1', c2: 'RED SKY 86' }], 'batches'));
    const chart = board.kpis.find((kpi) => kpi.title === 'Batches by variety');
    expect(chart?.visual).toBe('column');
    expect(chart?.views).toBeUndefined();
  });
});
