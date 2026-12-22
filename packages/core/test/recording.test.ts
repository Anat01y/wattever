import { expect, it } from 'vitest';
import { Recording } from '../src';

const at = (time: number, current = 1, voltage = 10) => ({ time, voltage, current, power: voltage * current });

it('integrates charge and energy', () => {
  const r = new Recording();
  for (let s = 0; s <= 3600; s++) r.add(at(s * 1000));
  expect(r.ampHours).toBeCloseTo(1, 6);
  expect(r.wattHours).toBeCloseTo(10, 6);
});
it('does not integrate across a gap', () => {
  const r = new Recording();
  r.add(at(0)); r.add(at(3_600_000));
  expect(r.ampHours).toBe(0);
});
it('computes statistics over a window', () => {
  const r = new Recording();
  [1, 2, 3, 4].forEach((amps, i) => r.add(at(i * 1000, amps)));
  expect(r.stats('current', 1000, 2000)).toEqual({ min: 2, max: 3, mean: 2.5 });
  expect(r.stats('current', 9000)).toBeNull();
});
it('stays bounded and keeps the newest samples', () => {
  const r = new Recording(100);
  for (let i = 0; i < 1000; i++) r.add(at(i));
  expect(r.length).toBeLessThanOrEqual(110);
  expect(r.time.at(-1)).toBe(999);
});
it('round-trips and exports CSV', () => {
  const r = new Recording();
  r.add(at(0)); r.add(at(500));
  const copy = Recording.from(JSON.parse(JSON.stringify(r)));
  expect(copy.toCsv()).toBe(r.toCsv());
  expect(r.toCsv().split('\n')[2]).toMatch(/^1970-01-01T\d\d:\d\d:00\.500[+-]\d\d:\d\d,0\.500,10\.0000,1\.0000000,10\.0000000$/);
  expect(Date.parse(r.toCsv().split('\n')[2]!.split(',')[0]!)).toBe(500);
});

it('averages over time, so uneven readings and gaps do not skew it', () => {
  const r = new Recording();
  // 1 A for 4 s read twice, then 3 A for 1 s read ten times, after a pause that must not count.
  for (const [time, current] of [[0, 1], [4000, 1], [60_000, 3], ...Array.from({ length: 10 }, (_, i) => [60_100 + i * 100, 3])] as [number, number][]) r.add({ time, voltage: 5, current, power: 5 * current });
  expect(r.stats('current')!.mean).toBeCloseTo((1 * 4 + 3 * 1) / 5, 6);
  expect(r.stats('current')!.mean * 5 / 3600).toBeCloseTo(r.ampHours, 9);
  expect(r.density(60_000)).toEqual({ count: 11, intervalMs: 100 });
});
