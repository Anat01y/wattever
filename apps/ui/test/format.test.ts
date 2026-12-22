import { expect, it } from 'vitest';
import { amps, axisLabels, charge, clock, duration, elapsed, energy, watts } from '../src/format';

it('tells moments within one minute apart', () => {
  const t = Date.UTC(2026, 11, 22, 10, 43, 41, 900);
  expect(clock(t)).not.toBe(clock(t + 1000)); expect(clock(t, 1)).not.toBe(clock(t + 100, 1)); expect(clock(t, 1)).toMatch(/41[.,]9/);
});
it('formats elapsed time without rounding into 60 seconds', () => {
  expect([elapsed(5300, 1), elapsed(59_990, 1), elapsed(65_000), elapsed(3_729_000), elapsed(-5)]).toEqual(['0:05.3', '1:00.0', '1:05', '1:02:09', '0:00']);
});
it('gives lengths and amounts a unit that fits their size', () => {
  expect([duration(590), duration(25_500), duration(125_000), duration(3_720_000)]).toEqual(['0.59 s', '25.5 s', '2 min 5 s', '1 h 2 min']);
  expect([charge(0.000182), charge(0.0456), charge(1.5), energy(0.00091), watts(0.0033), watts(12.5)]).toEqual(['0.182 mAh', '45.60 mAh', '1.500 Ah', '0.910 mWh', '3.30 mW', '12.50 W']);
});
it('shows small currents in µA and mA, and idle noise as zero', () => {
  expect([0, 0.17e-6, 8.33e-6, 33.34e-6, 0.00099996, 0.01234, 0.04999, 0.05, 1.5, -20e-6].map(amps))
    .toEqual(['0.000 A', '0.000 A', '8.3 µA', '33.3 µA', '1.00 mA', '12.34 mA', '49.99 mA', '0.050 A', '1.500 A', '-20.0 µA']);
  expect([charge(0), charge(0.55e-6), watts(25.08e-6)]).toEqual(['0.000 mAh', '0.550 µAh', '25.1 µW']);
  expect([axisLabels([0, 2e-5, 4e-5], 'A'), axisLabels([0, 0.0025], 'A'), axisLabels([0, 0.05, 0.1], 'A'), axisLabels([0, 0.02], 'V')])
    .toEqual([['0 µA', '20 µA', '40 µA'], ['0 mA', '2.5 mA'], ['0 A', '0.05 A', '0.1 A'], ['0 V', '0.02 V']]);
});
