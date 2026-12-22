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
  expect(r.toCsv().split('\n')[2]).toBe('1970-01-01T00:00:00.500Z,0.500,10.0000,1.0000,10.0000');
});
