import { expect, it } from 'vitest';
import { charge, clock, duration, elapsed, energy, watts } from '../src/format';

it('tells moments within one minute apart', () => {
  const t = Date.UTC(2026, 11, 22, 10, 43, 41, 900);
  expect(clock(t)).not.toBe(clock(t + 1000)); expect(clock(t, 1)).not.toBe(clock(t + 100, 1)); expect(clock(t, 1)).toMatch(/41[.,]9/);
});
it('formats elapsed time without rounding into 60 seconds', () => {
  expect([elapsed(5300, 1), elapsed(59_990, 1), elapsed(65_000), elapsed(3_729_000), elapsed(-5)]).toEqual(['0:05.3', '1:00.0', '1:05', '1:02:09', '0:00']);
});
it('gives lengths and amounts a unit that fits their size', () => {
  expect([duration(590), duration(25_500), duration(125_000), duration(3_720_000)]).toEqual(['0.59 s', '25.5 s', '2 min 5 s', '1 h 2 min']);
  expect([charge(0.000182), charge(0.0456), charge(1.5), energy(0.00091), watts(0.0033), watts(12.5)]).toEqual(['0.182 mAh', '45.60 mAh', '1.500 Ah', '0.910 mWh', '0.003 W', '12.50 W']);
});
