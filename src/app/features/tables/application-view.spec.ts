import type { Cells, Column } from '@core/models';
import { makeSheet } from '@shared/testing/test-helpers';
import { applicationLayout, applicationPivot, gapsOf, isGap, shownOrder, withGaps, withoutColumns } from './application-view';

const columns: Column[] = [
  { key: 'c4', name: 'ID', type: 'number', auto: true },
  { key: 'c2', name: 'Zone', type: 'link', aliases: ['Zone plot', 'zone_plot'] },
  { key: 'c5', name: 'Application', type: 'text', aliases: ['Application round', 'application_round'] },
  { key: 'c6', name: 'Disease', type: 'text' },
  { key: 'c1', name: 'Date', type: 'date' },
  { key: 'c7', name: 'Chemical', type: 'text' },
  { key: 'c8', name: 'Dose', type: 'text' },
];
const row = (id: string, zone: string, application: string, disease = '', date = '', chemical = '', dose = ''): Cells => ({ c4: id, c2: zone, c5: application, c6: disease, c1: date, c7: chemical, c8: dose });
const sheet = makeSheet(18, 'Fungicide', columns, [
  row('1', 'A1', '1st Application', 'Anthracnose', '2026-06-22', 'Mancozeb', '2 g/L'),
  row('2', 'A1', '10th Application', 'Anthracnose', '2026-09-20', 'Azoxystrobin', '1 ml/L'),
  row('3', 'A1', '2nd Application', 'Powdery Mildew', '2026-07-03', 'Copper hydroxide', '1.8 g/L'),
  row('4', 'A2', '1st Application'),
  row('5', 'A2', '2nd Application', 'Anthracnose', '2026-06-24', 'Mancozeb', '2 g/L'),
], 'pesticides');

describe('the by-application view', () => {
  it('is for a table with a plot and an application column, telling what was done under each (not the ID)', () => {
    const layout = applicationLayout(sheet)!;
    expect(layout.plot.name).toBe('Zone');
    expect(layout.application.name).toBe('Application');
    expect(layout.fields.map((field) => field.name)).toEqual(['Disease', 'Date', 'Chemical', 'Dose']);
    expect(applicationLayout(makeSheet(1, 'Pruning', [columns[1], columns[4]], [], 'pruning'))).toBeNull();
  });

  it('is on a table whose application column has the sheet\'s own name', () => {
    const own = makeSheet(2, 'Fertilizer', [{ key: 'c1', name: 'Zone', type: 'link' }, { key: 'c2', name: 'application_round', type: 'text' }, { key: 'c3', name: 'quantity', type: 'number' }], [], 'fertigation');
    expect(applicationLayout(own)?.application.name).toBe('application_round');
  });

  it('is on Pruning, its rounds (Round name) as the applications, the round number left out', () => {
    const pruning = makeSheet(8, 'Pruning', [
      { key: 'c4', name: 'ID', type: 'number', auto: true },
      { key: 'c5', name: 'Plan', type: 'number' },
      { key: 'c2', name: 'Zone', type: 'link', aliases: ['Zone plot', 'zone_plot'] },
      { key: 'c6', name: 'Round', type: 'number', aliases: ['Pruning round', 'pruning_round', 'pruning_round_type_id'] },
      { key: 'c7', name: 'Round name', type: 'text', aliases: ['round_name'] },
      { key: 'c8', name: 'Plants', type: 'number' },
      { key: 'c11', name: 'Date', type: 'date' },
    ], [
      { c4: '1', c5: '1', c2: 'A1', c6: '2', c7: '2nd Pruning', c8: '1587', c11: '2026-08-06' },
      { c4: '2', c5: '1', c2: 'A1', c6: '1', c7: '1st Pruning', c8: '1555', c11: '2026-07-08' },
    ], 'pruning');
    const layout = applicationLayout(pruning)!;
    expect(layout.application.name).toBe('Round name');
    expect(layout.fields.map((field) => field.name)).toEqual(['Plan', 'Plants', 'Date']);
    expect(applicationPivot(pruning, pruning.rows)!.rounds).toEqual(['1st Pruning', '2nd Pruning']);
  });

  it('makes a line for each plot and a column for each application, 1st, 2nd … 10th in order', () => {
    const pivot = applicationPivot(sheet, sheet.rows)!;
    expect(pivot.rounds).toEqual(['1st Application', '2nd Application', '10th Application']);
    expect(pivot.lines.map((line) => line.plot)).toEqual(['A1', 'A2']);
    const first = pivot.lines[0].done.get('1st Application')!;
    expect(first).toEqual({ c6: 'Anthracnose', c1: '22/06/2026', c7: 'Mancozeb', c8: '2 g/L' });
    // A2's 1st application was never done: its fields are blank, but it is there.
    expect(pivot.lines[1].done.get('1st Application')).toEqual({ c6: '', c1: '', c7: '', c8: '' });
    // And a plot with no 10th has nothing under it.
    expect(pivot.lines[1].done.has('10th Application')).toBe(false);
  });

  it('names the applications a sheet only numbers: 1st Fertilizer Application on Fertigation, 1st Application elsewhere', () => {
    const numbered: Column[] = [
      { key: 'c2', name: 'Zone', type: 'link' },
      { key: 'c5', name: 'Application', type: 'text', aliases: ['Application round', 'application_round'] },
      { key: 'c8', name: 'Applied', type: 'yesno' },
      { key: 'c6', name: 'Fertilizer', type: 'text' },
    ];
    const rounds = ['2', '1', '3', '11', '12', '13', '21', '22', '23', '4th top-up'];
    const rows = rounds.map((round) => ({ c2: 'A1', c5: round, c8: 'true', c6: 'Urea' }));
    const fert = makeSheet(7, 'Fertigation', numbered, rows, 'fertigation');
    const pivot = applicationPivot(fert, fert.rows)!;
    expect(pivot.rounds).toEqual([
      '1st Fertilizer Application', '2nd Fertilizer Application', '3rd Fertilizer Application',
      // A round with a name of its own keeps it, in its place.
      '4th top-up',
      '11th Fertilizer Application', '12th Fertilizer Application', '13th Fertilizer Application',
      '21st Fertilizer Application', '22nd Fertilizer Application', '23rd Fertilizer Application',
    ]);
    // What was done is under the name the heading shows.
    expect(pivot.lines[0].done.get('2nd Fertilizer Application')).toEqual({ c8: 'Yes', c6: 'Urea' });
    // The Fungicide tab numbers its rounds too: they are its applications.
    const spray = makeSheet(9, 'Pesticides', numbered, rows.slice(0, 2), 'pesticides');
    expect(applicationPivot(spray, spray.rows)!.rounds).toEqual(['1st Application', '2nd Application']);
  });

  it("tells an application written as a row for each fertilizer on one line, as the farm's sheet has it: status, what, how much", () => {
    const items: Column[] = [
      { key: 'c4', name: 'ID', type: 'number', auto: true },
      { key: 'c2', name: 'Zone', type: 'link', aliases: ['Zone plot', 'zone_plot', 'Block', 'block'] },
      { key: 'c5', name: 'Application', type: 'text', aliases: ['Application no', 'application_no'] },
      { key: 'c6', name: 'Fertilizer', type: 'text' },
      { key: 'c14', name: 'Planned quantity', type: 'number' },
      { key: 'c15', name: 'Planned unit', type: 'text' },
      { key: 'c7', name: 'Quantity', type: 'number' },
      { key: 'c17', name: 'Unit', type: 'text' },
      { key: 'c1', name: 'Date', type: 'date' },
      { key: 'c3', name: 'Planned date', type: 'date' },
      { key: 'c21', name: 'Status', type: 'text' },
      { key: 'c9', name: 'Item', type: 'number' },
      { key: 'c22', name: 'Note', type: 'text' },
    ];
    const fertilizer = makeSheet(7, 'Fertigation', items, [
      { c4: '1', c2: 'A49', c5: '1', c6: 'Fish', c14: '5', c15: 'L', c7: '5', c17: 'L', c21: 'Applied' },
      { c4: '2', c2: 'A49', c5: '1', c6: 'MgS', c14: '210', c15: 'g', c7: '210', c17: 'g', c21: 'Applied' },
      { c4: '3', c2: 'A49', c5: '2', c6: 'Fish', c14: '5', c15: 'L', c21: 'Upcoming' },
      { c4: '4', c2: 'A49', c5: '2', c6: 'Urea', c14: '3', c15: 'kg', c21: 'Upcoming' },
      { c4: '5', c2: 'A49', c5: '3', c6: 'Fish', c14: '5', c15: 'L', c21: 'Applied' },
      { c4: '6', c2: 'A49', c5: '3', c6: 'Urea', c14: '3', c15: 'kg', c21: 'Skipped' },
      { c4: '7', c2: 'A49', c5: '4', c6: 'Fish', c14: '5', c15: 'L', c21: 'Missed' },
      // No block: on no plot's line.
      { c4: '8', c5: '1', c6: 'Ca', c7: '210', c17: 'g', c21: 'Applied' },
    ], 'fertigation');
    const pivot = applicationPivot(fertilizer, fertilizer.rows)!;
    expect(pivot.lines.map((line) => line.plot)).toEqual(['A49']);
    expect(pivot.unplaced).toBe(1);
    // What it tells of an application on one line, in the sheet's order: the status first, then the plan date, the actual date, what,
    // how much and the note (not the units, the plan's quantity, nor the ID or the item number). The sheet's columns show though empty.
    expect(pivot.layout.fields.map((field) => field.name)).toEqual(['Status', 'Planned date', 'Date', 'Fertilizer', 'Quantity', 'Note']);
    expect(pivot.layout.labels).toEqual({ c1: 'Actual date' });
    expect([...pivot.layout.always!].sort()).toEqual(['c1', 'c22', 'c3', 'c6', 'c7']);
    expect(withoutColumns(pivot, new Set(['c1', 'c22', 'c21'])).layout.fields.map((field) => field.name)).toEqual(['Status', 'Planned date', 'Date', 'Fertilizer', 'Quantity', 'Note'].filter((name) => name !== 'Status'));
    expect(pivot.layout.status?.name).toBe('Status');
    const [line] = pivot.lines;
    const first = line.done.get('1st Fertilizer Application')!;
    expect([first['c21'], first['c6'], first['c7']]).toEqual(['Applied', 'Fish, MgS', '5L, 210g']);
    // Still to come: how much the plan has for it. Partly given: each word with its rows.
    expect(line.done.get('2nd Fertilizer Application')!['c7']).toBe('5L, 3kg');
    expect(line.done.get('3rd Fertilizer Application')!['c21']).toBe('1 Applied · 1 Skipped');
    // Its status is drawn in the colour of what it says.
    expect([...['1st', '2nd', '3rd', '4th'].map((name) => line.tone?.get(`${name} Fertilizer Application`))]).toEqual(['success', 'neutral', 'warning', 'danger']);
    // The date is in none of its rows: empty (and missing).
    expect(first['c1']).toBe('');
    expect([...line.empty.get('1st Fertilizer Application')!].sort()).toEqual(['c1', 'c22', 'c3']);
  });

  it('keeps a line for each row of an application when the table has nothing to list them by', () => {
    const plain: Column[] = [
      { key: 'c2', name: 'Zone', type: 'link' },
      { key: 'c5', name: 'Application', type: 'text' },
      { key: 'c6', name: 'Dose', type: 'text' },
      { key: 'c1', name: 'Date', type: 'date' },
    ];
    const twice = makeSheet(9, 'Pesticides', plain, [{ c2: 'A1', c5: '1st Application', c6: '2 g/L' }, { c2: 'A1', c5: '1st Application', c6: '' }], 'pesticides');
    const pivot = applicationPivot(twice, twice.rows)!;
    expect(pivot.lines[0].done.get('1st Application')).toEqual({ c6: '2 g/L\n', c1: '' });
  });

  it("shows the plan date right before the day it was done, side by side, the rest after in the table's order", () => {
    const pruning: Column[] = [
      { key: 'c2', name: 'Zone', type: 'link' },
      { key: 'c7', name: 'Round name', type: 'text' },
      { key: 'c8', name: 'Plants', type: 'number' },
      { key: 'c9', name: 'Applicable', type: 'yesno' },
      { key: 'c10', name: 'Planned date', type: 'date' },
      { key: 'c11', name: 'Date', type: 'date' },
    ];
    const sheet = makeSheet(8, 'Pruning', pruning, [{ c2: 'A1', c7: '1st Pruning', c8: '5', c9: 'true', c10: '2026-07-01', c11: '2026-07-02' }], 'pruning');
    const layout = applicationPivot(sheet, sheet.rows)!.layout;
    const date = layout.fields.find((field) => field.key === 'c11');
    const planned = layout.fields.find((field) => field.key === 'c10');
    // Whichever the application folds to, the two dates lead together, the plan first.
    expect(shownOrder(layout, date).map((field) => field.name)).toEqual(['Planned date', 'Date', 'Plants', 'Applicable']);
    expect(shownOrder(layout, planned).map((field) => field.name)).toEqual(['Planned date', 'Date', 'Plants', 'Applicable']);
    const plain = { ...layout, fields: layout.fields.filter((field) => field.key !== 'c10') };
    expect(shownOrder(plain, date).map((field) => field.name)).toEqual(['Date', 'Plants', 'Applicable']);
  });

  it('shows only the rows it is given (a search keeps some plots)', () => {
    const pivot = applicationPivot(sheet, sheet.rows.filter((r) => r.data['c2'] === 'A2'))!;
    expect(pivot.lines.map((line) => line.plot)).toEqual(['A2']);
    expect(pivot.rounds).toEqual(['1st Application', '2nd Application']);
  });

  it('with Missing data on, keeps only the plots missing something, each with all its applications', () => {
    const rows = [
      ...sheet.rows,
      { ...sheet.rows[0], rowId: 99, data: row('6', 'A3', '1st Application', 'Anthracnose', '2026-06-22', 'Mancozeb', '2 g/L') },
    ];
    // The columns the Data Check finds a gap in (the ID is never one).
    const gaps = new Map([['c6', 1], ['c1', 1], ['c7', 1], ['c8', 1]]);
    const pivot = applicationPivot(sheet, rows)!;
    const missing = withGaps(pivot, gaps);
    // A2's 1st application has nothing entered: A2 is kept, with its 2nd (all filled) beside it; A1 and A3 are complete.
    expect(missing.lines.map((line) => line.plot)).toEqual(['A2']);
    expect([...missing.lines[0].done.keys()]).toEqual(['1st Application', '2nd Application']);
    // The applications along the top stay as they were.
    expect(missing.rounds).toEqual(pivot.rounds);
    const a2 = missing.lines[0];
    expect(isGap(a2, '1st Application', 'c1', gaps)).toBe(true);
    expect(isGap(a2, '2nd Application', 'c1', gaps)).toBe(false);
    // No row for A2's 10th application: nothing to fill in, so not a gap.
    expect(isGap(a2, '10th Application', 'c1', gaps)).toBe(false);
    expect(gapsOf(pivot, a2, '1st Application', gaps).map((field) => field.name)).toEqual(['Disease', 'Date', 'Chemical', 'Dose']);
  });

  it('marks only the columns with a gap, and calls a 0 entered', () => {
    const fert = makeSheet(7, 'Fertigation', [
      { key: 'c2', name: 'Zone', type: 'link' },
      { key: 'c5', name: 'Application', type: 'text' },
      { key: 'c1', name: 'Date', type: 'date' },
      { key: 'c6', name: 'Fertilizer', type: 'text' },
      { key: 'c7', name: 'Quantity', type: 'number' },
    ], [
      { c2: 'A4', c5: '1st Application', c1: '2026-06-15', c6: 'Compost', c7: '136.83' },
      { c2: 'A4', c5: '2nd Application', c1: '', c6: ' ', c7: '0' },
    ], 'fertigation');
    const gaps = new Map([['c1', 1], ['c6', 1]]);
    const line = applicationPivot(fert, fert.rows)!.lines[0];
    expect(isGap(line, '2nd Application', 'c1', gaps)).toBe(true);
    expect(isGap(line, '2nd Application', 'c6', gaps)).toBe(true);
    expect(isGap(line, '2nd Application', 'c7', gaps)).toBe(false);
    expect(isGap(line, '1st Application', 'c1', gaps)).toBe(false);
  });

  it('leaves out the columns the page leaves out (nothing entered in any row), so a folded application keeps a date that has one', () => {
    // As the Fertilizer table is: a Date and a Note nobody fills in, the date in "applied".
    const fert = makeSheet(17, 'Fertilizer', [
      { key: 'c2', name: 'Zone', type: 'link' },
      { key: 'c1', name: 'Date', type: 'date' },
      { key: 'c3', name: 'Note', type: 'text' },
      { key: 'c5', name: 'application_round', type: 'text' },
      { key: 'c6', name: 'applied', type: 'date' },
      { key: 'c7', name: 'fertilizer_type', type: 'text' },
    ], [
      { c2: 'A1', c5: '1st Application', c6: '2026-06-15', c7: 'Compost' },
      { c2: 'A1', c5: '2nd Application', c6: '2026-06-29', c7: 'NPK 15-15-15' },
    ], 'fertigation');
    const pivot = applicationPivot(fert, fert.rows)!;
    expect(pivot.layout.fields.map((field) => field.name)).toEqual(['Date', 'Note', 'applied', 'fertilizer_type']);
    const shown = withoutColumns(pivot, new Set(['c1', 'c3']));
    expect(shown.layout.fields.map((field) => field.name)).toEqual(['applied', 'fertilizer_type']);
    // The first date left is the one a folded application keeps.
    expect(shown.layout.fields.find((field) => field.type === 'date')!.name).toBe('applied');
    expect(shown.lines).toBe(pivot.lines);
    // Nothing to leave out, or everything: the view as it is.
    expect(withoutColumns(pivot, new Set())).toBe(pivot);
    expect(withoutColumns(pivot, new Set(['c1', 'c3', 'c6', 'c7']))).toBe(pivot);
  });
  it("does not call the plot's planting date an Actual date of each application (the Fertilizer tab of 2026-11-27)", () => {
    const fert = makeSheet(
      7,
      'Fertigation',
      [
        { key: 'c22', name: 'Planned date', type: 'date' },
        { key: 'c1', name: 'Date', type: 'date' },
        { key: 'c2', name: 'Zone', type: 'link' },
        { key: 'c5', name: 'Application', type: 'text' },
        { key: 'c6', name: 'Fertilizer', type: 'text' },
        { key: 'c21', name: 'Status', type: 'text' },
        { key: 'c28', name: 'Planting date', type: 'date' },
      ],
      // A row for each item of the round, as the tab has it.
      [
        { c22: '2026-08-01', c1: '2026-08-01', c2: 'A49', c5: '1', c21: 'On time', c28: '2026-07-25' },
        { c22: '2026-08-01', c1: '2026-08-01', c2: 'A49', c5: '1', c21: 'On time', c28: '2026-07-25' },
      ],
      'fertigation',
    );
    const layout = applicationPivot(fert, fert.rows)!.layout;
    expect(layout.labels).toEqual({ c1: 'Actual date' });
    expect(layout.fields.map((field) => field.key)).not.toContain('c28');
  });
});

