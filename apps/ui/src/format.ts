import { quantity, type Channel } from '@wattever/core';

/** One place for how numbers and times look, so the same value never reads differently on two screens. */
const pad = (n: number) => String(n).padStart(2, '0');

const clocks = [0, 1, 2, 3].map((digits) => new Intl.DateTimeFormat(undefined, {
  hour: '2-digit', minute: '2-digit', second: '2-digit', ...(digits ? { fractionalSecondDigits: digits as 1 | 2 | 3 } : {}),
}));
const shortClock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

/** Local time of day, always with seconds: loads change much faster than once a minute. */
export const clock = (ms: number, digits: 0 | 1 | 2 | 3 = 0) => clocks[digits]!.format(ms);
export const clockMinutes = (ms: number) => shortClock.format(ms);

/** Time since a start, such as 0:05.3 or 1:02:09. */
export function elapsed(ms: number, digits = 0): string {
  const unit = 10 ** digits;
  const total = Math.round((Math.max(0, ms) / 1000) * unit) / unit;
  const whole = Math.floor(total);
  const fraction = digits ? (total - whole).toFixed(digits).slice(1) : '';
  const minutes = Math.floor(whole / 60);
  return (minutes < 60 ? `${minutes}:` : `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:`) + pad(whole % 60) + fraction;
}

/** A length of time with its units, such as 5.30 s, 2 min 5 s or 1 h 2 min. */
export function duration(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  const s = Math.round(ms / 1000);
  return s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor(s / 60) % 60} min`;
}

const small = (value: number, unit: string) => {
  const size = Math.abs(value);
  if (size >= 5e-10 && size < 1e-5) return `${(value * 1e6).toFixed(3)} µ${unit}`;
  const milli = size < 1;
  const shown = milli ? value * 1000 : value;
  return `${shown.toFixed(Math.abs(shown) < 10 ? 3 : Math.abs(shown) < 100 ? 2 : 1)} ${milli ? 'm' : ''}${unit}`;
};
export const charge = (ampHours: number) => small(ampHours, 'Ah');
export const energy = (wattHours: number) => small(wattHours, 'Wh');

/** Figure and unit of a reading, with the unit that fits its size. */
export const reading = (channel: Channel, value: number): [figure: string, unit: string] =>
  (channel === 'voltage' ? [value.toFixed(3), 'V'] : quantity(value, channel === 'current' ? 'A' : 'W'));
export const amps = (value: number) => reading('current', value).join(' ');
export const watts = (value: number) => reading('power', value).join(' ');

/** Axis labels share one unit, chosen by the largest. */
export function axisLabels(ticks: number[], unit: string): string[] {
  const top = Math.max(0, ...ticks.map(Math.abs));
  const [factor, prefix] = unit === 'V' || top === 0 || top >= 0.05 ? [1, ''] : top < 1e-3 ? [1e6, 'µ'] : [1e3, 'm'];
  return ticks.map((v) => `${+(v * factor).toFixed(3)} ${prefix}${unit}`);
}
