import { type ComponentFixture, TestBed } from '@angular/core/testing';

import type { KpiVisual } from '@core/models';
import type { ChartPoint } from './dashboard-model';
import { axisScale, compactNumber, insideFit, insideSpot, KpiChart, valueLabels } from './kpi-chart';

const points: ChartPoint[] = [
  { label: 'Chili', value: 400 },
  { label: 'Cow', value: 260 },
  { label: 'Goat', value: 180 },
  { label: 'Bean', value: 140 },
];

/** Each chart drawn by `draw`, so a test can hover over it. */
const drawn = new WeakMap<HTMLElement, ComponentFixture<KpiChart>>();

/** What the hover tooltip says over each mark: "name | line | line" (a line: "name value", or just the value). */
function tips(el: HTMLElement, selector: string) {
  const fixture = drawn.get(el)!;
  return [...el.querySelectorAll(selector)].map((mark) => {
    mark.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    fixture.detectChanges();
    const tip = el.querySelector('.tip');
    const lines = [...(tip?.querySelectorAll('.tip-line') ?? [])].map((line) => [...line.querySelectorAll('span')].map((part) => part.textContent!.trim()).join(' '));
    return [tip?.querySelector('strong')?.textContent?.trim(), ...lines].join(' | ');
  });
}

describe('KpiChart: the newer charts', () => {
  beforeAll(() => {
    // jsdom has no layout: the chart keeps its default width.
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
      observe() {}
      disconnect() {}
      unobserve() {}
    };
  });

  function draw(visual: KpiVisual, data: ChartPoint[] = points, extra: { value?: number | null; goal?: number | null } = {}) {
    const fixture = TestBed.createComponent(KpiChart);
    fixture.componentRef.setInput('points', data);
    fixture.componentRef.setInput('visual', visual);
    if (extra.value !== undefined) fixture.componentRef.setInput('value', extra.value);
    if (extra.goal !== undefined) fixture.componentRef.setInput('goal', extra.goal);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    drawn.set(el, fixture);
    return el;
  }

  it('area: the line, and the area under it closed to the axis', () => {
    const el = draw('area');
    const area = el.querySelector('polygon')!.getAttribute('points')!.split(' ');
    const line = el.querySelector('polyline')!.getAttribute('points')!.split(' ');
    expect(line.length).toBe(4);
    expect(area.length).toBe(line.length + 2); // down to the axis at each end
    expect(el.querySelectorAll('circle').length).toBe(4);
  });

  it('line: names every point when its label is short enough to fit under it', () => {
    const days = Array.from({ length: 10 }, (_, index) => ({ label: `D${index + 1}`, value: 100 + index }));
    const el = draw('line', days);
    const names = [...el.querySelectorAll('svg text.axis')].map((text) => text.textContent?.trim());
    for (const day of days) expect(names).toContain(day.label);
  });

  it('waterfall: a step per group rising from where the one before ended, then a Total of them all', () => {
    const el = draw('waterfall');
    const bars = [...el.querySelectorAll('path.mark')];
    expect(bars.length).toBe(5);
    expect(el.textContent).toContain('Total');
    expect(el.textContent).toContain('980'); // 400 + 260 + 180 + 140
    // Each step starts where the last ended: the first bar's top is above the second's bottom... (each rises).
    // A rising step's outline goes up from its foot to its rounded top (the same 5px under every top), so where it turns is its top.
    const tops = bars.map((bar) => Number(bar.getAttribute('d')!.match(/V([\d.]+)/)![1]));
    expect(tops[1]).toBeLessThan(tops[0]);
  });

  it('every bar has the same round end as a column, square where it stands: a stack, a bar on its side, a waterfall step', () => {
    const round = (d: string | null) => /a5 5 0 0 [01]/.test(d ?? '');
    // A column, and a waterfall's steps.
    expect([...draw('column').querySelectorAll('path.grow-y')].every((bar) => round(bar.getAttribute('d')))).toBe(true);
    expect([...draw('waterfall').querySelectorAll('path.mark')].every((bar) => round(bar.getAttribute('d')))).toBe(true);
    // A bar on its side: its far end rounded (no rx on all four corners, as before).
    const side = [...draw('bar').querySelectorAll('path.grow-x')];
    expect(side.length).toBe(points.length);
    expect(side.every((bar) => round(bar.getAttribute('d')))).toBe(true);
    // A stack: its parts cut to a column's outline, each column its own, so the top part's corners are round however thin.
    const fixture = TestBed.createComponent(KpiChart);
    fixture.componentRef.setInput('points', [{ key: 'B1', label: 'B1', value: 11 }, { key: 'B2', label: 'B2', value: 9 }]);
    fixture.componentRef.setInput('visual', 'stacked');
    fixture.componentRef.setInput('series', [
      { label: 'Stem rot', points: [{ key: 'B1', label: 'B1', value: 10 }, { key: 'B2', label: 'B2', value: 5 }] },
      { label: 'Leaf rot', points: [{ key: 'B1', label: 'B1', value: 1 }, { key: 'B2', label: 'B2', value: 4 }] },
    ]);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    // (jsdom finds the clipPath by its id: its own name is matched in lower case.)
    const clips = [...el.querySelectorAll('svg [id*="-stack-"]')];
    expect(clips.every((clip) => clip.localName === 'clipPath')).toBe(true);
    expect(clips.length).toBe(2);
    expect(new Set(clips.map((clip) => clip.id)).size).toBe(2);
    expect(clips.every((clip) => round(clip.querySelector('path')!.getAttribute('d')))).toBe(true);
    const cut = [...el.querySelectorAll('g[clip-path]')];
    expect(cut.map((group) => group.getAttribute('clip-path'))).toEqual(clips.map((clip) => `url(#${clip.id})`));
    expect(cut.map((group) => group.querySelectorAll('rect:not(.gloss)').length)).toEqual([2, 2]);
  });

  it('funnel: the largest first, each narrower than the one before', () => {
    const el = draw('funnel', [...points].reverse());
    const widths = [...el.querySelectorAll('rect')].map((rect) => Number(rect.getAttribute('width')));
    expect(widths.length).toBe(4);
    expect([...widths].sort((a, b) => b - a)).toEqual(widths);
    expect(tips(el, 'rect')[0]).toBe('Chili | 400 | Of the first 100%');
  });

  it('treemap: a box per group, the biggest group the biggest box, all inside the chart', () => {
    const el = draw('treemap');
    const boxes = [...el.querySelectorAll('rect')].map((rect) => ({ w: Number(rect.getAttribute('width')), h: Number(rect.getAttribute('height')) }));
    expect(boxes.length).toBe(4);
    const areas = boxes.map((box) => box.w * box.h);
    expect(areas[0]).toBe(Math.max(...areas));
    expect(Math.round(areas.reduce((a, b) => a + b, 0))).toBeGreaterThan(0);
  });

  it('radar: a spoke per group and the shape of their values; fewer than three groups say so', () => {
    const el = draw('radar');
    expect(el.querySelectorAll('line').length).toBe(4);
    expect(el.querySelectorAll('polygon').length).toBe(5); // four rings and the shape
    expect(draw('radar', points.slice(0, 2)).textContent).toContain('at least 3 groups');
  });

  it('gauge: the number, a dial filled to it, and a tick at the goal; red under the goal, green at it', () => {
    const under = draw('gauge', [], { value: 28254, goal: 30000 });
    expect(under.textContent).toContain('28,254');
    expect(under.textContent).toContain('Goal: 30,000');
    const colour = (el: HTMLElement) => el.querySelectorAll('path')[1].getAttribute('stroke');
    const met = draw('gauge', [], { value: 31000, goal: 30000 });
    expect(colour(under)).not.toBe(colour(met));
    expect(under.querySelector('line')).toBeTruthy();
    // No goal: no tick.
    expect(draw('gauge', [], { value: 5, goal: null }).querySelector('line')).toBeNull();
  });

  it('lollipop: negative and positive values sit on opposite sides of a shared zero baseline', () => {
    const el = draw('lollipop', [{ label: 'Loss', value: -10 }, { label: 'Gain', value: 20 }]);
    const zero = Number(el.querySelector('.zero')!.getAttribute('x1'));
    const dots = [...el.querySelectorAll('.comparison-point')].map((dot) => Number(dot.getAttribute('cx')));
    expect(dots.some((x) => x < zero)).toBe(true);
    expect(dots.some((x) => x > zero)).toBe(true);
    expect(el.querySelector('svg')!.getAttribute('aria-label')).toBe('Lollipop chart');
    expect(tips(el, '.comparison-point')).toContain('Loss | -10');
    expect(el.innerHTML).not.toMatch(/NaN|Infinity/);
  });

  it('dot: retains zero values, excludes non-finite values, and bounds large category lists without summing averages', () => {
    const el = draw('dot', [{ label: 'Invalid', value: NaN }, ...Array.from({ length: 14 }, (_, i) => ({ label: `Group ${i}`, value: i }))]);
    expect(el.querySelectorAll('.comparison-point').length).toBe(12);
    expect(el.textContent).toContain('12 largest of 14 groups');
    expect(el.textContent).not.toContain('Other');
    expect(el.innerHTML).not.toMatch(/NaN|Infinity/);
    const zeros = draw('dot', [{ label: 'Zero', value: 0 }]);
    expect(zeros.querySelectorAll('.comparison-point').length).toBe(1);
    expect(tips(zeros, '.comparison-point')).toEqual(['Zero | 0']);
    expect(zeros.innerHTML).not.toMatch(/NaN|Infinity/);
    const extremes = draw('dot', [{ label: 'Low', value: -Number.MAX_VALUE }, { label: 'High', value: Number.MAX_VALUE }]);
    for (const circle of extremes.querySelectorAll('.comparison-point')) expect(Number.isFinite(Number(circle.getAttribute('cx')))).toBe(true);
  });

  it('pareto: ranks contributions and reaches a cumulative 100% on a separate percentage scale', () => {
    const el = draw('pareto', [{ label: 'Small', value: 10 }, { label: 'Large', value: 60 }, { label: 'Middle', value: 30 }]);
    expect(tips(el, '.pareto-bar')).toEqual(['Large | 60 | Cumulative 60.0%', 'Middle | 30 | Cumulative 90.0%', 'Small | 10 | Cumulative 100.0%']);
    expect(tips(el, '.cumulative-point')).toEqual(['Large | Cumulative 60.0%', 'Middle | Cumulative 90.0%', 'Small | Cumulative 100.0%']);
    expect(el.querySelector('.cumulative-line')).toBeTruthy();
    expect(el.innerHTML).not.toMatch(/NaN|Infinity/);
    const many = draw('pareto', Array.from({ length: 20 }, (_, i) => ({ label: `Group ${i}`, value: 1 })));
    expect(many.querySelectorAll('.pareto-bar').length).toBe(12);
    expect(tips(many, '.cumulative-point').at(-1)).toContain('100.0%');
    expect(many.textContent).toContain('Remaining groups combined');
  });

  it('polar: equal-angle areas, rather than radii, are proportional to positive values', () => {
    const el = draw('polar', [{ label: 'Nine', value: 9 }, { label: 'One', value: 1 }, { label: 'Zero', value: 0 }]);
    const paths = [...el.querySelectorAll('.polar-sector')].map((p) => p.getAttribute('d')!);
    expect(paths.length).toBe(2);
    const radii = paths.map((path) => Number(path.match(/ A ([\d.]+)/)![1]));
    expect((radii[0] / radii[1]) ** 2).toBeCloseTo(9);
    expect(el.textContent).toContain('90.0%');
    expect(el.innerHTML).not.toMatch(/NaN|Infinity/);
    expect(draw('polar', [{ label: 'Only group', value: 3 }]).querySelector('.polar-sector')!.getAttribute('d')).toContain('A 1 1 0 1 1');
  });

  it('share charts explain unsuitable negative or all-zero data and new charts retain the empty state', () => {
    for (const type of ['pareto', 'polar'] as const) {
      for (const values of [[-1, 2], [0, 0]]) {
        const el = draw(type, values.map((value, i) => ({ label: `Group ${i}`, value })));
        expect(el.querySelector('svg')).toBeNull();
        expect(el.textContent).toContain('non-negative values with a positive total');
      }
    }
    for (const type of ['lollipop', 'dot', 'pareto', 'polar'] as const) {
      expect(draw(type, []).textContent).toContain('No rows to chart yet.');
    }
  });

  it('column timeline: a place for every day that scrolls sideways, a bar only on the days with rows', () => {
    const days: ChartPoint[] = Array.from({ length: 30 }, (_, index) => {
      const day = String(index + 1).padStart(2, '0');
      const has = index === 0 || index === 9 || index === 29;
      return { key: `2026-07-${day}`, label: `${day}/07/2026`, value: has ? 100 : 0, ...(has ? {} : { empty: true }) };
    });
    const fixture = TestBed.createComponent(KpiChart);
    fixture.componentRef.setInput('points', days);
    fixture.componentRef.setInput('visual', 'column');
    fixture.componentRef.setInput('timeline', true);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelectorAll('rect, path.grow-y').length).toBe(3);
    // Every one of the 30 days is named (the year on the first only), the axis is kept apart from what scrolls.
    const named = [...el.querySelectorAll('.day-scroll text.axis')].map((text) => text.textContent?.trim());
    expect(named.length).toBe(30);
    expect(named[0]).toBe('01/07/2026');
    expect(named[1]).toBe('02/07');
    expect(el.querySelectorAll('.day-axis text.axis').length).toBe(5);
    // Wider than the room there is (30 days × the room each needs), so it scrolls.
    const svg = el.querySelector('.day-scroll svg')!;
    expect(Number(svg.getAttribute('width'))).toBeGreaterThan(30 * 60);
    // Without the timeline, the 30 points are grouped to 12 as before.
    const plain = TestBed.createComponent(KpiChart);
    plain.componentRef.setInput('points', days.map(({ empty, ...point }) => point));
    plain.componentRef.setInput('visual', 'column');
    plain.detectChanges();
    expect((plain.nativeElement as HTMLElement).querySelectorAll('rect, path.grow-y.mark').length).toBe(12);
  });
});

describe('KpiChart: a bar chart shows its top few', () => {
  beforeAll(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
      observe() {}
      disconnect() {}
      unobserve() {}
    };
  });
  const bars = (data: ChartPoint[]) => {
    const fixture = TestBed.createComponent(KpiChart);
    fixture.componentRef.setInput('points', data);
    fixture.componentRef.setInput('visual', 'bar');
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };

  it('puts the biggest first', () => {
    const el = bars([{ label: 'Small', value: 1 }, { label: 'Big', value: 10 }, { label: 'Middle', value: 4 }]);
    expect([...el.querySelectorAll('text.name')].map((name) => name.textContent)).toEqual(['Big', 'Middle', 'Small']);
  });
  it('folds everything after the top five into one row with what they come to', () => {
    const data = Array.from({ length: 9 }, (_, index) => ({ label: `V${index + 1}`, value: 10 - index }));
    const el = bars(data);
    const names = [...el.querySelectorAll('text.name')].map((name) => name.textContent);
    expect(names).toEqual(['V1', 'V2', 'V3', 'V4', 'V5', '… 4 more']);
    // The four folded away are 5 + 4 + 3 + 2.
    expect(el.querySelectorAll('text.value')[5].textContent).toContain('14');
  });
  it('a sixth bar is not folded to save one row', () => {
    const el = bars(Array.from({ length: 6 }, (_, index) => ({ label: `V${index + 1}`, value: 10 - index })));
    expect(el.querySelectorAll('text.name')).toHaveLength(6);
  });
});

describe('KpiChart: drawn in, as the web charts are', () => {
  beforeAll(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
      observe() {}
      disconnect() {}
      unobserve() {}
    };
  });

  function chartOf(visual: KpiVisual, extra: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(KpiChart);
    fixture.componentRef.setInput('points', points);
    fixture.componentRef.setInput('visual', visual);
    for (const [name, value] of Object.entries(extra)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    drawn.set(el, fixture);
    return el;
  }

  it('grows the bars, draws the lines and spins the slices in, the numbers after; a tooltip over each, no slow title', () => {
    for (const visual of ['column', 'bar', 'waterfall', 'pareto', 'funnel'] as const) {
      const el = chartOf(visual);
      expect(el.querySelector('.grow-y, .grow-x'), visual).toBeTruthy();
      // Its numbers fade in once the bars are up (a pareto has none: its line comes after).
      if (visual !== 'pareto') expect(el.querySelector('.after'), visual).toBeTruthy();
    }
    for (const visual of ['line', 'area'] as const) {
      const line = chartOf(visual).querySelector('polyline.draw-line') as SVGElement;
      expect(Number(line.style.getPropertyValue('--len')), visual).toBeGreaterThan(100);
    }
    for (const visual of ['pie', 'donut', 'polar'] as const) expect(chartOf(visual).querySelector('g.spin-in'), visual).toBeTruthy();
    // A stack grows as one (its parts in one group), so it doesn't open up gaps as it rises.
    const series = [
      { label: 'Ripe', points: points.map((point) => ({ ...point })) },
      { label: 'Unripe', points: points.map((point) => ({ ...point, value: 10 })) },
    ];
    const stacked = chartOf('stacked', { series });
    expect(stacked.querySelectorAll('g.grow-y').length).toBe(4);
    expect(stacked.querySelectorAll('g.grow-y rect:not(.gloss)').length).toBe(8);
    // Every kind has the hover tooltip instead of the browser's slow title.
    for (const visual of ['column', 'bar', 'line', 'area', 'pie', 'donut', 'waterfall', 'pareto', 'polar', 'funnel', 'treemap', 'lollipop', 'dot', 'radar'] as const) {
      expect(chartOf(visual).querySelector('title'), visual).toBeNull();
    }
    expect(tips(chartOf('donut'), 'path')[0]).toBe('Chili | 400 · 40.8%');
    expect(tips(chartOf('treemap'), 'rect')[0]).toBe('Chili | 400');
  });
});

describe('KpiChart: a pie, a donut and a 3D pie with their labels round them', () => {
  beforeAll(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
      observe() {}
      disconnect() {}
      unobserve() {}
    };
  });

  // The plants of nine zones, as on Plant Progress.
  const zones: ChartPoint[] = [19255, 10243, 18942, 10037, 18962, 14028, 19278, 11623, 28500].map((value, index) => ({ label: String(index + 1), key: String(index + 1), value }));

  function pie(data: ChartPoint[], width = 480, visual: KpiVisual = 'donut') {
    const fixture = TestBed.createComponent(KpiChart);
    fixture.componentRef.setInput('points', data);
    fixture.componentRef.setInput('visual', visual);
    fixture.componentRef.setInput('zoneColours', true);
    fixture.componentInstance.width.set(width);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('gives each zone a rounded ring segment, and says its name, share and amount beside it, by a dot in its colour on a line to it', () => {
    const el = pie(zones);
    expect(el.querySelectorAll('path.slice').length).toBe(9);
    expect(el.querySelectorAll('.ring-leader').length).toBe(9);
    expect(el.querySelectorAll('.ring-key').length).toBe(9);
    expect([...el.querySelectorAll('.ring-name')].map((name) => name.textContent!.trim())).toEqual(zones.map((zone) => `Zone ${zone.label}`));
    expect([...el.querySelectorAll('.ring-pct')].map((pct) => pct.textContent!.trim())).toEqual(['13%', '7%', '13%', '7%', '13%', '9%', '13%', '8%', '19%']);
    expect([...el.querySelectorAll('.ring-amount')].at(-1)!.textContent!.trim()).toBe('28,500');
  });

  it('writes what it adds up to in the hole', () => {
    const el = pie(zones);
    expect(el.querySelector('.donut-total')!.textContent!.trim()).toBe('150,868');
  });

  it('draws the full pie as whole slices, each big one with its share in it, the total under it', () => {
    const el = pie(zones, 480, 'pie');
    const slices = [...el.querySelectorAll('path.slice')];
    expect(slices.length).toBe(9);
    // A slice runs from the middle of the pie: no hole.
    expect(slices.every((slice) => slice.getAttribute('d')!.startsWith('M 0 0'))).toBe(true);
    expect([...el.querySelectorAll('.pie-percent')].map((pct) => pct.textContent!.trim())).toEqual(['13%', '7%', '13%', '7%', '13%', '9%', '13%', '8%', '19%']);
    expect(el.querySelectorAll('.ring-name').length).toBe(9);
    expect(el.querySelector('.donut-total')).toBeNull();
    expect(el.querySelector('.pie-total')!.textContent).toContain('150,868');
  });

  it('draws the 3D pie tilted, with a wall only on the slices that face us', () => {
    const el = pie(zones, 480, 'pie3d');
    const slices = [...el.querySelectorAll('g.slice')];
    expect(slices.length).toBe(9);
    const walls = slices.filter((slice) => slice.querySelectorAll('path').length === 2).length;
    expect(walls).toBeGreaterThan(0);
    expect(walls).toBeLessThan(9);
    expect(el.querySelectorAll('.ring-name').length).toBe(9);
    expect(el.querySelector('.pie-total')!.textContent).toContain('150,868');
    // Flattened by its tilt, it is shorter than the round pie.
    const round = Number(pie(zones, 480, 'pie').querySelector('svg.pie')!.getAttribute('height'));
    expect(Number(el.querySelector('svg.pie')!.getAttribute('height'))).toBeLessThan(round);
  });

  it('keeps the labels of a side apart and inside the chart, even for many slices', () => {
    const many = [...zones, { label: '10', key: '10', value: 400 }, { label: '11', key: '11', value: 300 }];
    const el = pie(many, 540);
    const svg = el.querySelector('svg.pie')!;
    const [width, height] = [Number(svg.getAttribute('width')), Number(svg.getAttribute('height'))];
    const names = [...el.querySelectorAll('.ring-name')].map((name) => ({ x: Number(name.getAttribute('x')), y: Number(name.getAttribute('y')) }));
    for (const spot of names) {
      expect(spot.x).toBeGreaterThan(0);
      expect(spot.x).toBeLessThan(width);
      expect(spot.y).toBeGreaterThan(0);
      // The figures line sits 15px under the name.
      expect(spot.y + 15).toBeLessThan(height);
    }
    for (const side of [names.filter((spot) => spot.x > width / 2), names.filter((spot) => spot.x <= width / 2)]) {
      const ys = side.map((spot) => spot.y).sort((a, b) => a - b);
      ys.slice(1).forEach((y, index) => expect(y - ys[index]).toBeGreaterThanOrEqual(35));
    }
  });
});

describe('KpiChart: a pie with its labels inside', () => {
  beforeAll(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
      observe() {}
      disconnect() {}
      unobserve() {}
    };
  });

  // The plants of ten zones, as the user's Plant Progress pie has them: zone 2 a thin slice.
  const zones: ChartPoint[] = [151232, 39875, 120862, 86807, 67643, 95815, 111268, 56294, 146616, 99531].map((value, index) => ({ label: String(index + 1), key: String(index + 1), value }));

  function pie(width: number, visual: KpiVisual = 'pie', inside = true) {
    const fixture = TestBed.createComponent(KpiChart);
    fixture.componentRef.setInput('points', zones);
    fixture.componentRef.setInput('visual', visual);
    fixture.componentRef.setInput('zoneColours', true);
    fixture.componentRef.setInput('labelsInside', inside);
    fixture.componentInstance.width.set(width);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }
  const scaleOf = (el: HTMLElement) => Number(/scale\(([\d.]+)\)/.exec(el.querySelector('svg.pie > g')!.getAttribute('transform')!)![1]);
  const text = (el: HTMLElement, selector: string) => [...el.querySelectorAll(selector)].map((node) => node.textContent!.replace(/\s+/g, ' ').trim());

  it('writes the names in the slices, with no lines out to the sides, and draws the pie bigger for the room', () => {
    const el = pie(1000);
    expect(el.querySelectorAll('.ring-leader').length).toBe(0);
    expect(el.querySelectorAll('.ring-name').length).toBe(0);
    expect(text(el, '.in-name')).toContain('Zone 1');
    expect(text(el, '.in-name')).toContain('Zone 9');
    expect(scaleOf(el)).toBeGreaterThan(scaleOf(pie(1000, 'pie', false)));
    expect(el.querySelector('.pie-total')!.textContent).toContain('975,943');
  });

  it('names every zone once: in its slice, or (a slice too thin for its name) in the line under the pie', () => {
    const el = pie(1000);
    const under = text(el, '.in-rest-name');
    const named = [...text(el, '.in-name'), ...under].sort();
    expect(named).toEqual(zones.map((zone) => `Zone ${zone.label}`).sort());
    // Zone 2, 4% of the pie, has no room for its name; zones 8, 5 and 4 (6 to 9%) do, a little further out where they are wider.
    expect(under).toEqual(['Zone 2']);
    expect(text(el, '.in-rest li')[0]).toContain('39,875');
  });

  it('keeps the labels inside at a narrow width too (a pie, no list beside it), and on the donut and the 3D pie', () => {
    const narrow = pie(300);
    expect(narrow.querySelector('svg.pie')).not.toBeNull();
    expect(narrow.querySelector('.legend')).toBeNull();
    expect(scaleOf(narrow)).toBe((300 - 32) / 2);
    for (const visual of ['donut', 'pie3d'] as const) {
      const el = pie(1000, visual);
      expect(el.querySelectorAll('.ring-leader').length, visual).toBe(0);
      expect(el.querySelectorAll('.in-name').length, visual).toBeGreaterThan(0);
    }
  });
});

describe('what of a label fits in its slice', () => {
  const at = { along: 100, deep: 120, squash: 1 };
  const up = -Math.PI / 2;

  it('a wide slice holds the name, share and amount; a narrower one its name and share; a thin one its share or nothing', () => {
    expect(insideFit({ ...at, angle: 1.2, mid: up }, 'Zone 1', '15% · 151,232', '15%')).toBe('full');
    expect(insideFit({ ...at, angle: 0.6, mid: up }, 'Zone 1', '15% · 151,232', '15%')).toBe('name');
    expect(insideFit({ ...at, angle: 0.3, mid: up }, 'Zone 2', '4% · 39,875', '4%')).toBe('share');
    expect(insideFit({ ...at, angle: 0.1, mid: up }, 'Zone 2', '1% · 9,875', '1%')).toBe('none');
  });

  it('a slice pointing sideways is as tall as it is wide across, so it holds two lines only when wide enough', () => {
    // Pointing right: the label runs along it (deep enough), but its two lines stand across it.
    expect(insideFit({ ...at, angle: 0.3, mid: 0 }, 'Zone 2', '4% · 39,875', '4%')).toBe('share');
    expect(insideFit({ ...at, angle: 0.5, mid: 0 }, 'Zone 2', '9% · 86,807', '9%')).toBe('full');
  });

  it('a pie\'s label goes further out, where its slice is wider, when more of it fits there; a donut\'s stays in its ring', () => {
    // Zone 5, 7% of the user's pie, pointing down: at 0.6 of the way out only its share fits, further out its name too.
    const angle = 0.07 * 2 * Math.PI;
    const mid = (70 / 180) * Math.PI;
    expect(insideFit({ angle, mid, along: 0.6 * 175, deep: 0.72 * 175, squash: 1 }, 'Zone 5', '7% · 67,643', '7%')).toBe('share');
    const spot = insideSpot('pie', 175, angle, mid, 1, 'Zone 5', '7% · 67,643', '7%');
    expect(spot.fit).toBe('name');
    expect(spot.at).toBeGreaterThan(0.6);
    // A big slice keeps its label at 0.6.
    expect(insideSpot('pie', 175, 1.2, -Math.PI / 2, 1, 'Zone 1', '15% · 151,232', '15%')).toEqual({ at: 0.6, fit: 'full' });
    expect(insideSpot('donut', 175, 1.2, -Math.PI / 2, 1, 'Zone 1', '15% · 151,232', '15%').at).toBeCloseTo(0.715);
  });

  it('a 3D pie, its top flattened, holds less than the round pie', () => {
    expect(insideFit({ ...at, angle: 0.5, mid: 0 }, 'Zone 2', '9% · 86,807', '9%')).toBe('full');
    expect(insideFit({ ...at, angle: 0.5, mid: 0, squash: 0.5 }, 'Zone 2', '9% · 86,807', '9%')).not.toBe('full');
  });
});

describe('KpiChart: the full name on hover', () => {
  beforeAll(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
      observe() {}
      disconnect() {}
      unobserve() {}
    };
  });

  it('writes the whole name of the column under the pointer, which the axis cut short', () => {
    const fixture = TestBed.createComponent(KpiChart);
    fixture.componentRef.setInput('points', [{ label: 'NB-2026-11-0001-Long', value: 21800 }, { label: 'NB-2026-11-0002-Long', value: 21500 }]);
    fixture.componentRef.setInput('visual', 'column');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('.tip')).toBeNull();
    el.querySelector('svg g')!.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    fixture.detectChanges();
    expect(el.querySelector('.tip strong')?.textContent).toBe('NB-2026-11-0001-Long');
    expect(el.querySelector('.tip')?.textContent).toContain('21,800');
    el.querySelector('svg g')!.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    fixture.detectChanges();
    expect(el.querySelector('.tip')).toBeNull();
  });
});

describe('KpiChart: zone colours', () => {
  beforeAll(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
      observe() {}
      disconnect() {}
      unobserve() {}
    };
  });

  const zones: ChartPoint[] = [
    { label: '1', value: 146 },
    { label: '2', value: 99 },
    { label: '10', value: 40 },
    { label: '(blank)', value: 0 },
  ];

  function fills(visual: KpiVisual, zoneColours: boolean) {
    const fixture = TestBed.createComponent(KpiChart);
    fixture.componentRef.setInput('points', zones);
    fixture.componentRef.setInput('visual', visual);
    fixture.componentRef.setInput('zoneColours', zoneColours);
    fixture.detectChanges();
    return [...(fixture.nativeElement as HTMLElement).querySelectorAll('rect, path.mark')]
      .map((rect) => rect.getAttribute('fill'))
      .filter((fill) => !!fill && fill !== 'transparent');
  }

  it('column: each zone number is painted as the Zone Map paints it, the blank one plain', () => {
    const colours = fills('column', true);
    expect(colours.slice(0, 3)).toEqual(['#7BF542', '#E83CF5', '#5BAD5B']);
    expect(colours[3]).not.toBe('#7BF542');
  });

  it('bar: the same colours', () => {
    expect(fills('bar', true).slice(0, 3)).toEqual(['#7BF542', '#E83CF5', '#5BAD5B']);
  });

  it('without the flag every column keeps the one colour', () => {
    expect(new Set(fills('column', false)).size).toBe(1);
  });
});

describe('KpiChart: the mark under the pointer', () => {
  beforeAll(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
      observe() {}
      disconnect() {}
      unobserve() {}
    };
  });

  const keyed: ChartPoint[] = points.map((point) => ({ ...point, key: point.label }));

  function chartOf(visual: KpiVisual, extra: Record<string, unknown> = {}) {
    const fixture = TestBed.createComponent(KpiChart);
    fixture.componentRef.setInput('points', keyed);
    fixture.componentRef.setInput('visual', visual);
    for (const [name, value] of Object.entries(extra)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('every chart of marks has its marks answering the pointer (the mark, or the group it is in, is what is hovered)', () => {
    for (const visual of ['column', 'bar', 'waterfall', 'pareto', 'funnel', 'treemap', 'polar', 'pie', 'donut'] as const) {
      const { el } = chartOf(visual);
      const marks = [...el.querySelectorAll('.mark')];
      expect(marks.length, visual).toBeGreaterThanOrEqual(4);
      for (const mark of marks) expect(mark.closest('.pick'), visual).toBeTruthy();
    }
    // The dots of a line grow under the pointer; a stack's columns are marks as groups.
    expect(chartOf('line').el.querySelectorAll('circle.dotmark').length).toBe(4);
    const series = [{ label: 'Ripe', points: keyed }, { label: 'Unripe', points: keyed.map((point) => ({ ...point, value: 10 })) }];
    expect(chartOf('stacked', { series }).el.querySelectorAll('.pick > g.mark').length).toBe(4);
  });

  it('a slice moves out along its middle line when pointed at (the unit circle, so a fraction of the radius)', () => {
    const { el } = chartOf('donut');
    const slices = [...el.querySelectorAll<SVGPathElement>('path.slice')];
    expect(slices.length).toBe(4);
    // Chili is 400 of 980: from the top, round to 40.8% of the circle.
    const mid = -Math.PI / 2 + (400 / 980) * Math.PI;
    expect(Number(slices[0].style.getPropertyValue('--dx'))).toBeCloseTo(Math.cos(mid) * 0.045, 6);
    expect(Number(slices[0].style.getPropertyValue('--dy'))).toBeCloseTo(Math.sin(mid) * 0.045, 6);
  });

  it('the names over the other slices step back while one is pointed at, and come back after', () => {
    const { fixture, el } = chartOf('pie');
    expect(el.querySelectorAll('svg.pie g.late').length).toBe(4);
    expect(el.querySelectorAll('.recede').length).toBe(0);
    el.querySelectorAll('path.slice')[1].dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    fixture.detectChanges();
    const receded = [...el.querySelectorAll('svg.pie g.late')].map((label) => label.classList.contains('recede'));
    expect(receded).toEqual([true, false, true, true]);
    el.querySelectorAll('path.slice')[1].dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    fixture.detectChanges();
    expect(el.querySelectorAll('.recede').length).toBe(0);
  });

  it('the slice a click kept stays moved out, the others dimmed', () => {
    const { el } = chartOf('pie', { pickable: true, selected: ['Cow'] });
    const slices = [...el.querySelectorAll('path.slice')];
    expect(slices.map((slice) => slice.classList.contains('lit'))).toEqual([false, true, false, false]);
    expect(slices.map((slice) => slice.classList.contains('dim'))).toEqual([true, false, true, true]);
    // Nothing kept: nothing is moved out.
    expect(chartOf('pie', { pickable: true }).el.querySelectorAll('path.slice.lit').length).toBe(0);
  });
});

describe('the value axis and the amounts over the columns', () => {
  it('steps the axis by 1, 2, 2.5 or 5 times a power of ten, its top the first step at or over the largest value', () => {
    // The unhealthy seedlings: 26,445 at most is drawn to 30K in tens of thousands, not to 50,000 in 12,500s.
    expect(axisScale(26445)).toEqual({ top: 30000, ticks: [0, 10000, 20000, 30000] });
    expect(axisScale(200000)).toEqual({ top: 200000, ticks: [0, 50000, 100000, 150000, 200000] });
    expect(axisScale(95980)).toEqual({ top: 100000, ticks: [0, 25000, 50000, 75000, 100000] });
    expect(axisScale(3)).toEqual({ top: 3, ticks: [0, 1, 2, 3] });
    // From 1 to 10 the steps are whole numbers, so every line is written as it is (not 0, 3, 5, 8, 10 for 0, 2.5, 5, 7.5, 10).
    expect(axisScale(10)).toEqual({ top: 10, ticks: [0, 2, 4, 6, 8, 10] });
    expect(axisScale(13)).toEqual({ top: 15, ticks: [0, 5, 10, 15] });
    expect(axisScale(7)).toEqual({ top: 8, ticks: [0, 2, 4, 6, 8] });
    expect(axisScale(0.37)).toEqual({ top: 0.4, ticks: [0, 0.1, 0.2, 0.3, 0.4] });
    expect(axisScale(0).top).toBe(1);
  });

  it('writes big numbers short: 200K, 91.5K, 1.2M', () => {
    expect(compactNumber(200000)).toBe('200K');
    expect(compactNumber(91520)).toBe('91.5K');
    expect(compactNumber(91520, 0)).toBe('92K');
    expect(compactNumber(1234567)).toBe('1.2M');
    expect(compactNumber(950)).toBe('950');
  });

  const whole = (value: number) => value.toLocaleString('en');

  it('keeps the whole amounts when no two neighbours meet; else writes them all short, so two 200,000s side by side never run together', () => {
    // Seedlings by batch: B1 and B2 both 200,000, side by side at the same height, 35px apart.
    const seedlings = [200000, 200000, 88060, 68016, 91520];
    const ys = seedlings.map((value) => 200 - value / 1000);
    expect(valueLabels(seedlings, ys, 35, whole)).toEqual(['200K', '200K', '88.1K', '68K', '91.5K']);
    // With room for the whole numbers they stay whole.
    expect(valueLabels(seedlings, ys, 80, whole)).toEqual(['200,000', '200,000', '88,060', '68,016', '91,520']);
    // Neighbours at different heights don't meet, however close: the whole numbers stay.
    expect(valueLabels([26445, 17892], [20, 80], 35, whole)).toEqual(['26,445', '17,892']);
    // A column with no label (NaN) meets none.
    expect(valueLabels([200000, 0, 200000], [10, Number.NaN, 10], 40, whole)).toEqual(['200,000', '0', '200,000']);
    // Too close even for 92K: none, the tip still tells.
    expect(valueLabels([91520, 91520], [10, 10], 12, whole)).toBeNull();
  });

  it('draws the seedlings chart with its amounts short, and the axis in K', () => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
      observe() {}
      disconnect() {}
      unobserve() {}
    };
    const fixture = TestBed.createComponent(KpiChart);
    const batches = [200000, 200000, 88060, 68016, 91520, 91520, 95680, 89024, 95980, 90688, 67808, 80704];
    fixture.componentRef.setInput('points', batches.map((value, index) => ({ label: `B${index + 1}`, key: `B${index + 1}`, value })));
    fixture.componentRef.setInput('visual', 'column');
    fixture.componentInstance.width.set(475);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const values = [...el.querySelectorAll('text.value')].map((text) => text.textContent!.trim());
    expect(values.slice(0, 3)).toEqual(['200K', '200K', '88.1K']);
    expect([...el.querySelectorAll('text.axis')].map((text) => text.textContent!.trim()).slice(0, 5)).toEqual(['0', '50K', '100K', '150K', '200K']);
  });
});

describe('the modern column chart', () => {
  beforeAll(() => {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
      observe() {}
      disconnect() {}
      unobserve() {}
    };
  });

  const batches = [200000, 200000, 88060, 68016, 91520, 91520, 95680, 89024, 95980, 90688, 67808, 80704];
  function seedlings(width: number) {
    const fixture = TestBed.createComponent(KpiChart);
    fixture.componentRef.setInput('points', batches.map((value, index) => ({ label: `B${index + 1}`, key: `B${index + 1}`, value })));
    fixture.componentRef.setInput('visual', 'column');
    fixture.componentInstance.width.set(width);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('draws a dashed Average line across, its amount at the end', () => {
    const el = seedlings(475);
    expect(el.querySelector('.avg-text')!.textContent!.trim()).toBe('Avg 104.9K');
    expect(el.querySelectorAll('.avg-line').length).toBe(1);
  });

  it('keeps the biggest batches in full colour, the others a touch lighter', () => {
    const marks = [...seedlings(475).querySelectorAll('path.mark')];
    expect(marks.filter((mark) => !mark.classList.contains('soft')).length).toBe(2);
  });

  it('writes the amounts in the columns when they all fit, else all over them; a faint dashed grid over a solid baseline', () => {
    // Narrow: 200K is wider than its column, so every amount is over its column.
    expect(seedlings(475).querySelectorAll('text.value.in').length).toBe(0);
    // Wide: every amount fits in its column.
    const wide = seedlings(1400);
    expect(wide.querySelectorAll('text.value.in').length).toBe(batches.length);
    const grid = [...wide.querySelectorAll('line.grid')];
    expect(grid[0].classList.contains('dash')).toBe(false);
    expect(grid.slice(1).every((line) => line.classList.contains('dash'))).toBe(true);
  });
});
