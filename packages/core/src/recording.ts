import type { Sample } from './device';
import { csvFigure } from './quantity';

export interface Stats { min: number; max: number; mean: number }
export type Channel = 'voltage' | 'current' | 'power';

export interface RecordingSummary {
  id: string;
  name: string;
  startedAt: number;
  durationMs: number;
  samples: number;
  ampHours: number;
  wattHours: number;
}

/** Gaps longer than this (a dropped link, a sleeping laptop) are not integrated. */
export const MAX_GAP_MS = 5000;

/** Local time with its offset, so an export matches the clock on screen and is still unambiguous. */
function localIso(ms: number): string {
  const offset = -new Date(ms).getTimezoneOffset();
  const pad = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  return `${new Date(ms + offset * 60_000).toISOString().slice(0, -1)}${offset < 0 ? '-' : '+'}${pad(offset / 60)}:${pad(offset % 60)}`;
}

/** Time-stamped samples with charge and energy integrated from the readings. */
export class Recording {
  readonly time: number[] = [];
  readonly voltage: number[] = [];
  readonly current: number[] = [];
  readonly power: number[] = [];
  ampHours = 0;
  wattHours = 0;

  /** Added to incoming times after the system clock was set back. */
  private shift = 0;

  constructor(readonly maxSamples = Infinity) {}

  get length(): number {
    return this.time.length;
  }

  add(sample: Sample): void {
    const last = this.length - 1;
    if (last >= 0) {
      if (sample.time + this.shift < this.time[last]!) this.shift = this.time[last]! - sample.time;
      const ms = sample.time + this.shift - this.time[last]!;
      if (ms <= MAX_GAP_MS) {
        const hours = ms / 3_600_000;
        this.ampHours += ((this.current[last]! + sample.current) / 2) * hours;
        this.wattHours += ((this.power[last]! + sample.power) / 2) * hours;
      }
    }
    this.time.push(sample.time + this.shift);
    this.voltage.push(sample.voltage);
    this.current.push(sample.current);
    this.power.push(sample.power);
    if (this.length > this.maxSamples * 1.1) {
      const extra = this.length - this.maxSamples;
      for (const column of [this.time, this.voltage, this.current, this.power]) column.splice(0, extra);
    }
  }

  stats(channel: Channel, from = -Infinity, to = Infinity): Stats | null {
    let min = Infinity, max = -Infinity, sum = 0, count = 0, area = 0, covered = 0, last = -1;
    for (let i = 0; i < this.length; i++) {
      if (this.time[i]! < from || this.time[i]! > to) continue;
      const value = this[channel][i]!;
      if (value < min) min = value;
      if (value > max) max = value;
      sum += value;
      count++;
      const ms = last < 0 ? 0 : this.time[i]! - this.time[last]!;
      if (ms > 0 && ms <= MAX_GAP_MS) {
        area += ((this[channel][last]! + value) / 2) * ms;
        covered += ms;
      }
      last = i;
    }
    // Weighted by time, because readings are not evenly spaced. Average current times time is then the charge.
    return count ? { min, max, mean: covered ? area / covered : sum / count } : null;
  }

  /** How many readings a range holds and the usual time between them, ignoring gaps. */
  density(from = -Infinity, to = Infinity): { count: number; intervalMs: number | null } {
    let count = 0, steps = 0, covered = 0;
    for (let i = 0; i < this.length; i++) {
      if (this.time[i]! < from || this.time[i]! > to) continue;
      const ms = count++ ? this.time[i]! - this.time[i - 1]! : 0;
      if (ms > 0 && ms <= MAX_GAP_MS) { covered += ms; steps++; }
    }
    return { count, intervalMs: steps ? covered / steps : null };
  }

  toCsv(): string {
    const rows = ['time,elapsed_s,voltage_V,current_A,power_W'];
    for (let i = 0; i < this.length; i++) {
      rows.push([
        localIso(this.time[i]!),
        ((this.time[i]! - this.time[0]!) / 1000).toFixed(3),
        this.voltage[i]!.toFixed(4), csvFigure(this.current[i]!), csvFigure(this.power[i]!),
      ].join(','));
    }
    return rows.join('\n') + '\n';
  }

  toJSON() {
    const { time, voltage, current, power, ampHours, wattHours } = this;
    return { time, voltage, current, power, ampHours, wattHours };
  }

  /** Nearest sample to a moment, for cursors. */
  indexAt(time: number): number {
    let low = 0, high = this.length - 1;
    if (high < 0) return -1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.time[middle]! < time) low = middle + 1;
      else high = middle;
    }
    return low > 0 && time - this.time[low - 1]! <= this.time[low]! - time ? low - 1 : low;
  }

  /** Samples between two moments, with charge and energy integrated for that part only. */
  slice(from: number, to: number): Recording {
    const part = new Recording();
    for (let i = 0; i < this.length; i++) {
      const time = this.time[i]!;
      if (time >= from && time <= to) part.add({ time, voltage: this.voltage[i]!, current: this.current[i]!, power: this.power[i]! });
    }
    return part;
  }

  /** Reads an exported file. Totals are recomputed, so a file cannot carry wrong ones. */
  static parse(text: string): { name: string; recording: Recording } {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error('This is not a WattEver recording (JSON expected)');
    }
    const columns = (['time', 'voltage', 'current', 'power'] as const).map((key) => data?.[key]);
    const [time] = columns;
    const valid = columns.every((c) => Array.isArray(c) && c.length === (time as unknown[]).length && c.every((v) => Number.isFinite(v)));
    if (!Array.isArray(time) || !valid) throw new Error('This is not a WattEver recording');
    if (time.length < 2) throw new Error('This recording has no data');
    if (time.some((t: number, i) => Math.abs(t) > 8.64e15 || (i > 0 && t < time[i - 1]))) throw new Error('This recording has times out of order');
    const recording = new Recording();
    const [, voltage, current, power] = columns as number[][];
    time.forEach((t: number, i) => recording.add({ time: t, voltage: voltage![i]!, current: current![i]!, power: power![i]! }));
    return { name: typeof data.name === 'string' && data.name.trim() ? data.name.trim().slice(0, 100) : 'Imported recording', recording };
  }

  static from(data: ReturnType<Recording['toJSON']>): Recording {
    const recording = new Recording();
    for (const key of ['time', 'voltage', 'current', 'power'] as const) {
      for (const value of data[key]) recording[key].push(value);
    }
    recording.ampHours = data.ampHours;
    recording.wattHours = data.wattHours;
    return recording;
  }
}
