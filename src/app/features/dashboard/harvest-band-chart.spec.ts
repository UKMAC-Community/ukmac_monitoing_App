import { describe, expect, it } from 'vitest';

import { bandStats } from './harvest-band-chart';

describe('bandStats', () => {
  it('works out the mean and the sample standard deviation', () => {
    const s = bandStats([2, 4, 4, 4, 5, 5, 7, 9]);
    expect(s.mean).toBe(5);
    expect(s.sd).toBeCloseTo(2.138, 3);
  });

  it('sorts each value into normal, expected, low-yield alert or peak surge', () => {
    // mean 120, σ 15 (the farm example): 105–135 normal, 90–150 expected.
    const values = [120, 130, 145, 80, 160, 110, 120, 120, 120, 120];
    const s = bandStats(values);
    expect(s.status[0]).toBe('normal');
    expect(s.counts.low + s.counts.normal + s.counts.expected + s.counts.high).toBe(values.length);
    expect(bandStats([100, 100, 100, 100, 100, 100, 100, 100, 100, 10]).status[9]).toBe('low');
    expect(bandStats([10, 10, 10, 10, 10, 10, 10, 10, 10, 100]).status[9]).toBe('high');
  });

  it('has no spread for one value or for equal values', () => {
    expect(bandStats([5]).sd).toBe(0);
    expect(bandStats([5, 5, 5]).status).toEqual(['normal', 'normal', 'normal']);
  });
});
