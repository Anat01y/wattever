import { LIMITS, checkLimit, type Dps150 } from './device';
import type { Snapshot } from './protocol';

export type Step =
  | { kind: 'set'; voltage: number; current: number; seconds: number }
  | { kind: 'ramp'; quantity: 'voltage' | 'current'; from: number; to: number; seconds: number }
  | { kind: 'sweep'; quantity: 'voltage' | 'current'; from: number; to: number; step: number; dwellSeconds: number }
  | { kind: 'output'; on: boolean };

/** Any one of these ends the program early, with the output off. */
export interface StopConditions {
  currentAbove?: number;
  currentBelow?: number;
  voltageAbove?: number;
  temperatureAbove?: number;
  ampHours?: number;
  seconds?: number;
}

export interface Program {
  name: string;
  steps: Step[];
  repeat: number;
  stop: StopConditions;
}

export interface Progress {
  step: number;
  cycle: number;
  elapsedSeconds: number;
}

export type Outcome = { reason: 'finished' | 'cancelled' } | { reason: 'stopped'; detail: string };

const STOP_KEYS = ['currentAbove', 'currentBelow', 'voltageAbove', 'temperatureAbove', 'ampHours', 'seconds'] as const satisfies readonly (keyof StopConditions)[];

export const STOP_LABELS: Record<keyof StopConditions, string> = {
  currentAbove: 'Current above',
  currentBelow: 'Current below',
  voltageAbove: 'Voltage above',
  temperatureAbove: 'Supply temperature above',
  ampHours: 'Charge delivered',
  seconds: 'Total time',
};

/** One write plus its read-back takes about 150 ms, so faster updates would only queue up. */
const RAMP_PERIOD_S = 0.5;
export const MAX_SWEEP_POINTS = 5000;

export function sweepPoints(from: number, to: number, step: number): number[] {
  const size = Math.abs(step);
  if (!(size > 0)) throw new RangeError('Sweep step must be greater than 0');
  const count = Math.floor(Math.abs(to - from) / size + 1e-9);
  if (count + 2 > MAX_SWEEP_POINTS) throw new RangeError('Sweep has too many points');
  const sign = Math.sign(to - from);
  const points = Array.from({ length: count + 1 }, (_, i) => +(from + sign * size * i).toFixed(4));
  if (Math.abs(points.at(-1)! - to) > 1e-6) points.push(to);
  return points;
}

/** Throws on the first problem, so nothing reaches the supply unless every step is valid. */
export function validateProgram(program: Program): void {
  const { steps, repeat } = program;
  if (!steps.length) throw new RangeError('Add at least one step');
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10_000) throw new RangeError('Repeat must be 1 to 10000');
  steps.forEach((step, i) => {
    try {
      const time = (value: number, min: number) => {
        if (!Number.isFinite(value) || value < min || value > 604_800) throw new RangeError(`Time must be ${min} s to 7 days`);
      };
      if (step.kind === 'set') {
        checkLimit('voltage', step.voltage);
        checkLimit('current', step.current);
        time(step.seconds, 0);
      } else if (step.kind !== 'output') {
        checkLimit(step.quantity, step.from);
        checkLimit(step.quantity, step.to);
        if (step.kind === 'ramp') time(step.seconds, RAMP_PERIOD_S);
        else {
          time(step.dwellSeconds, 0.5);
          sweepPoints(step.from, step.to, step.step);
        }
      }
    } catch (error) {
      throw new RangeError(`Step ${i + 1}: ${(error as Error).message}`);
    }
  });
  for (const [name, value] of Object.entries(program.stop)) {
    if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
      throw new RangeError(`"${STOP_LABELS[name as keyof StopConditions]}" must be a number, 0 or more, or empty`);
    }
  }
}

/** Reads a saved or shared program. Unknown fields are dropped and every step is checked. */
export function parseProgram(input: unknown): Program {
  const fail = (what: string): never => { throw new Error(`This is not a WattEver program: ${what}`); };
  if (typeof input === 'string') {
    try { input = JSON.parse(input); } catch { fail('JSON expected'); }
  }
  const data = input as Partial<Record<keyof Program, unknown>> | null;
  if (typeof data !== 'object' || data === null || !Array.isArray(data.steps)) return fail('no steps');
  const steps = data.steps.map((raw: Record<string, unknown> | null, i): Step => {
    const number = (key: string) => (typeof raw?.[key] === 'number' ? (raw[key] as number) : fail(`step ${i + 1} needs a number for ${key}`));
    const quantity = () => (raw?.quantity === 'voltage' || raw?.quantity === 'current' ? raw.quantity : fail(`step ${i + 1} must change voltage or current`));
    switch (raw?.kind) {
      case 'set': return { kind: 'set', voltage: number('voltage'), current: number('current'), seconds: number('seconds') };
      case 'ramp': return { kind: 'ramp', quantity: quantity(), from: number('from'), to: number('to'), seconds: number('seconds') };
      case 'sweep': return { kind: 'sweep', quantity: quantity(), from: number('from'), to: number('to'), step: number('step'), dwellSeconds: number('dwellSeconds') };
      case 'output': return typeof raw.on === 'boolean' ? { kind: 'output', on: raw.on } : fail(`step ${i + 1} must say on or off`);
      default: return fail(`step ${i + 1} has an unknown type`);
    }
  });
  const stop: StopConditions = {};
  const given = (data.stop ?? {}) as Record<string, unknown>;
  for (const key of STOP_KEYS) {
    const value = given[key];
    // A limit that cannot be read must not be silently ignored.
    if (value !== undefined && value !== null) stop[key] = typeof value === 'number' ? value : fail(`stop condition ${key} must be a number`);
  }
  for (const key of Object.keys(given)) if (!(STOP_KEYS as readonly string[]).includes(key)) fail(`unknown stop condition ${key}`);
  const program: Program = {
    name: typeof data.name === 'string' && data.name.trim() ? data.name.trim().slice(0, 60) : 'Imported program',
    repeat: typeof data.repeat === 'number' ? data.repeat : 1,
    steps, stop,
  };
  validateProgram(program);
  return program;
}

export interface Clock {
  now(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export const realClock: Clock = {
  now: () => performance.now(),
  sleep: (ms, signal) => new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done);
  }),
};

class Stop extends Error {}

/**
 * Turns the output off after a run ended badly. If the supply cannot be reached the
 * output may still be on, and the caller has to say so.
 */
async function shutDown(device: Dps150, cause: unknown): Promise<void> {
  try {
    await device.setOutput(false);
  } catch {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`${reason}. The output could not be switched off and MAY STILL BE ON. Check the supply.`);
  }
}

/** Runs a program. Ends with the output off unless it finishes normally with `keepOutput`. */
export async function runProgram(
  device: Dps150, program: Program, signal: AbortSignal,
  options: { onProgress?: (p: Progress) => void; clock?: Clock; keepOutput?: boolean } = {},
): Promise<Outcome> {
  validateProgram(program);
  const clock = options.clock ?? realClock;
  const started = clock.now();
  const elapsed = () => (clock.now() - started) / 1000;
  let startAh = 0;
  let commandedOn = device.state.snapshot?.output ?? false;
  let position = { step: 0, cycle: 0 };

  const healthy = (): Snapshot => {
    if (signal.aborted) throw new Stop('cancelled');
    if (device.state.status !== 'connected') throw new Error(device.state.lostReason ?? 'Connection lost');
    const s = device.state.snapshot!;
    if (s.protection !== 'none') throw new Error(`${s.protection} protection tripped`);
    if (commandedOn && !s.output) throw new Error('The output was switched off outside the program');
    return s;
  };
  const check = () => {
    const s = healthy();
    const { stop } = program;
    const hit = (limit: number | undefined, met: (limit: number) => boolean) => limit !== undefined && met(limit);
    if (hit(stop.seconds, (l) => elapsed() >= l)) throw new Stop('Total time reached');
    if (hit(stop.voltageAbove, (l) => s.voltage > l)) throw new Stop(`Voltage went above ${stop.voltageAbove} V`);
    if (hit(stop.currentAbove, (l) => s.current > l)) throw new Stop(`Current went above ${stop.currentAbove} A`);
    if (hit(stop.temperatureAbove, (l) => s.temperature > l)) throw new Stop(`Supply temperature went above ${stop.temperatureAbove} °C`);
    if (hit(stop.ampHours, (l) => s.ampHours - startAh >= l)) throw new Stop(`${stop.ampHours} Ah delivered`);
    if (commandedOn && elapsed() > 2 && hit(stop.currentBelow, (l) => s.current < l)) throw new Stop(`Current fell below ${stop.currentBelow} A`);
    options.onProgress?.({ ...position, elapsedSeconds: elapsed() });
  };
  const waitUntil = async (deadline: number) => {
    check();
    while (clock.now() < deadline) {
      await clock.sleep(Math.min(250, deadline - clock.now()), signal);
      check();
    }
  };
  const apply = (quantity: 'voltage' | 'current', value: number) =>
    quantity === 'voltage' ? device.setVoltage(value) : device.setCurrent(value);

  const runStep = async (step: Step) => {
    const start = clock.now();
    switch (step.kind) {
      case 'output':
        // A trip is never cleared here: setOutput throws and the program fails.
        await device.setOutput(step.on);
        commandedOn = step.on;
        return;
      case 'set':
        await device.setBoth(step.voltage, step.current);
        return waitUntil(start + step.seconds * 1000);
      case 'ramp': {
        const end = start + step.seconds * 1000;
        await apply(step.quantity, step.from);
        for (;;) {
          await waitUntil(Math.min(end, clock.now() + RAMP_PERIOD_S * 1000));
          if (clock.now() >= end) break;
          const fraction = (clock.now() - start) / (end - start);
          await apply(step.quantity, +(step.from + (step.to - step.from) * fraction).toFixed(3));
        }
        // Always last, however the timing falls: later steps build on this value.
        return apply(step.quantity, step.to);
      }
      case 'sweep':
        for (const value of sweepPoints(step.from, step.to, step.step)) {
          await apply(step.quantity, value);
          await waitUntil(clock.now() + step.dwellSeconds * 1000);
        }
    }
  };

  try {
    // The supply only counts charge while metering is on.
    if (program.stop.ampHours !== undefined && !device.state.snapshot?.metering) await device.setMetering(true);
    startAh = device.state.snapshot?.ampHours ?? 0;
    for (let cycle = 0; cycle < program.repeat; cycle++) {
      for (let step = 0; step < program.steps.length; step++) {
        position = { step, cycle };
        check();
        await runStep(program.steps[step]!);
      }
    }
    healthy(); // The last change may have tripped the supply.
    if (!options.keepOutput) await device.setOutput(false);
    return { reason: 'finished' };
  } catch (error) {
    await shutDown(device, error);
    if (error instanceof Stop) {
      return error.message === 'cancelled' ? { reason: 'cancelled' } : { reason: 'stopped', detail: error.message };
    }
    throw error;
  }
}

export type Chemistry = 'li-ion' | 'li-ion-hv' | 'lifepo4' | 'lead-acid' | 'nimh';

export const CHEMISTRIES: Record<Chemistry, {
  label: string; cellVolts: number; minCellVolts: number; nominalCellVolts: number; maxC: number; defaultC: number;
  /** Set where a cell can be made for more than `maxC`. A nearly empty cell must not be charged that fast. */
  fast?: { maxC: number; minCellVolts: number };
}> = {
  'li-ion': { label: 'Li-ion / LiPo (4.20 V)', cellVolts: 4.2, minCellVolts: 2.5, nominalCellVolts: 3.7, maxC: 1, defaultC: 0.5, fast: { maxC: 5, minCellVolts: 3 } },
  'li-ion-hv': { label: 'Li-ion HV (4.35 V)', cellVolts: 4.35, minCellVolts: 2.5, nominalCellVolts: 3.8, maxC: 1, defaultC: 0.5, fast: { maxC: 5, minCellVolts: 3 } },
  'lifepo4': { label: 'LiFePO4 (3.65 V)', cellVolts: 3.65, minCellVolts: 2.0, nominalCellVolts: 3.2, maxC: 1, defaultC: 0.5, fast: { maxC: 5, minCellVolts: 2.5 } },
  'lead-acid': { label: 'Lead-acid (2.40 V)', cellVolts: 2.4, minCellVolts: 1.75, nominalCellVolts: 2, maxC: 0.3, defaultC: 0.1 },
  // Without a cell temperature sensor, only a slow timed charge is safe for NiMH.
  'nimh': { label: 'NiMH (slow, timed)', cellVolts: 1.55, minCellVolts: 0.9, nominalCellVolts: 1.2, maxC: 0.1, defaultC: 0.1 },
};

export interface ChargeSettings {
  chemistry: Chemistry;
  cells: number;
  capacityAh: number;
  chargeAmps: number;
  /** The user confirmed that this battery is made for more than the usual current. */
  allowFast?: boolean;
}

export interface ChargePlan {
  voltage: number;
  current: number;
  cutoffAmps: number | null;
  maxSeconds: number;
  maxAmpHours: number;
  minPackVolts: number;
}

const above = (amps: number, limit: number) => amps > limit * 1.001;

/** Whether this current is above the usual limit but possible once the user has accepted the risk. */
export function needsFastCharge({ chemistry, capacityAh, chargeAmps }: ChargeSettings): boolean {
  const { maxC, fast } = CHEMISTRIES[chemistry];
  return fast !== undefined && chargeAmps <= LIMITS.current[1] && above(chargeAmps, capacityAh * maxC) && !above(chargeAmps, capacityAh * fast.maxC);
}

export function planCharge(settings: ChargeSettings, maxVoltage: number): ChargePlan {
  const { cells, capacityAh, chargeAmps } = settings;
  const chemistry = CHEMISTRIES[settings.chemistry];
  if (!Number.isInteger(cells) || cells < 1) throw new RangeError('Cells must be a whole number, 1 or more');
  if (!Number.isFinite(capacityAh) || capacityAh < 0.05 || capacityAh > 500) throw new RangeError('Capacity must be 0.05 to 500 Ah');
  if (!Number.isFinite(chargeAmps) || chargeAmps <= 0 || chargeAmps > LIMITS.current[1]) {
    throw new RangeError(`Charge current must be above 0 and at most ${LIMITS.current[1]} A`);
  }
  const fast = needsFastCharge(settings);
  if (above(chargeAmps, capacityAh * chemistry.maxC) && !(fast && settings.allowFast)) {
    const most = capacityAh * (fast ? chemistry.maxC : chemistry.fast?.maxC ?? chemistry.maxC);
    throw new RangeError(`Charge current is too high: at most ${most.toFixed(2)} A for this battery`);
  }
  const voltage = +(cells * chemistry.cellVolts).toFixed(3);
  if (voltage > Math.min(maxVoltage, LIMITS.voltage[1])) {
    throw new RangeError(`This pack needs ${voltage} V, but the supply can only give ${Math.min(maxVoltage, LIMITS.voltage[1]).toFixed(1)} V now`);
  }
  const timed = settings.chemistry === 'nimh';
  return {
    voltage,
    current: chargeAmps,
    cutoffAmps: timed ? null : Math.max(0.02, capacityAh * 0.05),
    maxSeconds: Math.round((capacityAh / chargeAmps) * 3600 * (timed ? 1.4 : 2) + (timed ? 0 : 3600)),
    maxAmpHours: capacityAh * (timed ? 1.4 : 1.2),
    minPackVolts: +(cells * (fast ? chemistry.fast!.minCellVolts : chemistry.minCellVolts)).toFixed(3),
  };
}

export type ChargeOutcome = { reason: 'full' | 'cancelled' } | { reason: 'limit'; detail: string };

/**
 * Charges at constant current then constant voltage. A short low-current probe first
 * rejects a missing, reversed, over-discharged or wrongly configured pack.
 */
export async function runCharge(
  device: Dps150, plan: ChargePlan, signal: AbortSignal,
  options: { clock?: Clock; onPhase?: (phase: 'checking' | 'charging' | 'topping up') => void } = {},
): Promise<ChargeOutcome> {
  const clock = options.clock ?? realClock;
  const before = await device.refresh();
  if (before.output) throw new Error('Turn the output off before starting a charge');
  if (before.protection !== 'none') throw new Error(`Clear the ${before.protection} trip before starting a charge`);
  let startAh = before.ampHours;
  let on = false;

  const read = (): Snapshot => {
    if (signal.aborted) throw new Stop('cancelled');
    if (device.state.status !== 'connected') throw new Error(device.state.lostReason ?? 'Connection lost');
    const s = device.state.snapshot!;
    if (s.protection !== 'none') throw new Error(`${s.protection} protection tripped`);
    if (on && !s.output) throw new Error('The output was switched off during the charge');
    return s;
  };

  try {
    if (!before.metering) await device.setMetering(true);
    options.onPhase?.('checking');
    const probeAmps = Math.min(0.05, plan.current);
    await device.setCurrent(probeAmps);
    await device.setVoltage(plan.voltage);
    read(); // Cancelled meanwhile: do not energise the battery.
    await device.setOutput(true);
    on = true;
    await clock.sleep(3000, signal);
    await device.refresh();
    const probe = read();
    if (probe.current < probeAmps * 0.2 && probe.voltage > plan.voltage * 0.98) {
      throw new Error('No battery detected, or it is already full');
    }
    if (probe.voltage < plan.minPackVolts) {
      throw new Error(`Battery reads ${probe.voltage.toFixed(2)} V, below the safe minimum of ${plan.minPackVolts} V. Check the cell count, wiring and battery`);
    }

    options.onPhase?.('charging');
    startAh = probe.ampHours;
    const started = clock.now();
    await device.setCurrent(plan.current);
    let below = 0;
    let toppingUp = false;
    let flowed = false;
    for (;;) {
      await clock.sleep(1000, signal);
      const s = read();
      if ((clock.now() - started) / 1000 >= plan.maxSeconds) throw new Stop('Safety time limit reached');
      if (s.ampHours - startAh >= plan.maxAmpHours) throw new Stop('Safety charge limit reached');
      if (s.mode === 'CV' && !toppingUp) {
        toppingUp = true;
        options.onPhase?.('topping up');
      }
      // Several readings in a row, so one noisy sample cannot end the charge.
      below = plan.cutoffAmps !== null && s.mode === 'CV' && s.current <= plan.cutoffAmps ? below + 1 : 0;
      if (plan.cutoffAmps !== null && s.current > plan.cutoffAmps) flowed = true;
      if (below < 5) continue;
      // Charge current tapers off over minutes. A drop straight to nothing is a lost connection.
      if (flowed && s.current < plan.cutoffAmps! * 0.3) {
        throw new Stop('The current stopped suddenly, so the battery is not known to be full. Check its connection; its own protection may also have opened');
      }
      break;
    }
    await shutDown(device, 'Charge complete');
    return { reason: 'full' };
  } catch (error) {
    await shutDown(device, error);
    if (error instanceof Stop) {
      return error.message === 'cancelled' ? { reason: 'cancelled' } : { reason: 'limit', detail: error.message };
    }
    throw error;
  }
}
