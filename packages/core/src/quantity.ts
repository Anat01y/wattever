/** Below this a reading is only the noise of an idle output: up to 0.15 µA was measured. */
export const NOISE = 0.5e-6;

/**
 * Current and power with idle noise removed. Power is current times voltage, so with a battery on
 * the output its noise is several times larger and has to be judged by the current.
 */
export const quiet = (current: number, power: number): { current: number; power: number } =>
  (Math.abs(current) < NOISE ? { current: 0, power: 0 } : { current, power });

/**
 * A measured current or power split into figure and unit: µ below 1 m, m below 50 m, whole units above.
 * The steps follow the DPS-150P's own measuring ranges, so the digits never promise more than it can measure.
 */
export function quantity(value: number, unit: 'A' | 'W'): [figure: string, unit: string] {
  const size = Math.abs(value);
  if (size < NOISE) return ['0.000', unit];
  if (size < 0.99995e-3) return [(value * 1e6).toFixed(1), `µ${unit}`];
  if (size < 0.049995) return [(value * 1e3).toFixed(2), `m${unit}`];
  return [value.toFixed(unit === 'W' && size >= 9.9995 ? 2 : 3), unit];
}

/** For CSV files: a tenth of a microamp or microwatt. */
export const csvFigure = (value: number) => value.toFixed(7);
