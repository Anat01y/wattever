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
        if (!Number.isFinite(value) || value < min || value > 604_800) throw new RangeError(`time must be ${min} s to 7 days`);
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
    if (value !== undefined && (!Number.isFinite(value) || value < 0)) throw new RangeError(`Stop condition ${name} is not valid`);
  }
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
  const startAh = device.state.snapshot?.ampHours ?? 0;
  let commandedOn = device.state.snapshot?.output ?? false;
  let position = { step: 0, cycle: 0 };

  const check = () => {
    if (signal.aborted) throw new Stop('cancelled');
    if (device.state.status !== 'connected') throw new Error(device.state.lostReason ?? 'Connection lost');
    const s = device.state.snapshot!;
    if (s.protection !== 'none') throw new Error(`${s.protection} protection tripped`);
    if (commandedOn && !s.output) throw new Error('The output was switched off outside the program');
    const { stop } = program;
    const hit = (limit: number | undefined, met: (limit: number) => boolean) => limit !== undefined && met(limit);
    if (hit(stop.seconds, (l) => elapsed() >= l)) throw new Stop('Time limit reached');
    if (hit(stop.voltageAbove, (l) => s.voltage > l)) throw new Stop('Voltage limit reached');
    if (hit(stop.currentAbove, (l) => s.current > l)) throw new Stop('Current limit reached');
    if (hit(stop.temperatureAbove, (l) => s.temperature > l)) throw new Stop('Temperature limit reached');
    if (hit(stop.ampHours, (l) => s.ampHours - startAh >= l)) throw new Stop('Charge limit reached');
    if (commandedOn && elapsed() > 2 && hit(stop.currentBelow, (l) => s.current < l)) throw new Stop('Current fell below the limit');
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
        await device.setCurrent(step.current);
        await device.setVoltage(step.voltage);
        return waitUntil(start + step.seconds * 1000);
      case 'ramp': {
        const end = start + step.seconds * 1000;
        await apply(step.quantity, step.from);
        while (clock.now() < end) {
          await waitUntil(Math.min(end, clock.now() + RAMP_PERIOD_S * 1000));
          const fraction = Math.min(1, (clock.now() - start) / (end - start));
          await apply(step.quantity, +(step.from + (step.to - step.from) * fraction).toFixed(3));
        }
        return;
      }
      case 'sweep':
        for (const value of sweepPoints(step.from, step.to, step.step)) {
          await apply(step.quantity, value);
          await waitUntil(clock.now() + step.dwellSeconds * 1000);
        }
    }
  };

  try {
    for (let cycle = 0; cycle < program.repeat; cycle++) {
      for (let step = 0; step < program.steps.length; step++) {
        position = { step, cycle };
        check();
        await runStep(program.steps[step]!);
      }
    }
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
}> = {
  'li-ion': { label: 'Li-ion / LiPo (4.20 V)', cellVolts: 4.2, minCellVolts: 2.5, nominalCellVolts: 3.7, maxC: 1, defaultC: 0.5 },
  'li-ion-hv': { label: 'Li-ion HV (4.35 V)', cellVolts: 4.35, minCellVolts: 2.5, nominalCellVolts: 3.8, maxC: 1, defaultC: 0.5 },
  'lifepo4': { label: 'LiFePO4 (3.65 V)', cellVolts: 3.65, minCellVolts: 2.0, nominalCellVolts: 3.2, maxC: 1, defaultC: 0.5 },
  'lead-acid': { label: 'Lead-acid (2.40 V)', cellVolts: 2.4, minCellVolts: 1.75, nominalCellVolts: 2, maxC: 0.3, defaultC: 0.1 },
  // Without a cell temperature sensor, only a slow timed charge is safe for NiMH.
  'nimh': { label: 'NiMH (slow, timed)', cellVolts: 1.55, minCellVolts: 0.9, nominalCellVolts: 1.2, maxC: 0.1, defaultC: 0.1 },
};

export interface ChargeSettings {
  chemistry: Chemistry;
  cells: number;
  capacityAh: number;
  chargeAmps: number;
}

export interface ChargePlan {
  voltage: number;
  current: number;
  cutoffAmps: number | null;
  maxSeconds: number;
  maxAmpHours: number;
  minPackVolts: number;
}

export function planCharge(settings: ChargeSettings, maxVoltage: number): ChargePlan {
  const { cells, capacityAh, chargeAmps } = settings;
  const chemistry = CHEMISTRIES[settings.chemistry];
  if (!Number.isInteger(cells) || cells < 1) throw new RangeError('Cells must be a whole number, 1 or more');
  if (!Number.isFinite(capacityAh) || capacityAh < 0.05 || capacityAh > 500) throw new RangeError('Capacity must be 0.05 to 500 Ah');
  if (!Number.isFinite(chargeAmps) || chargeAmps <= 0 || chargeAmps > LIMITS.current[1]) {
    throw new RangeError(`Charge current must be above 0 and at most ${LIMITS.current[1]} A`);
  }
  if (chargeAmps > capacityAh * chemistry.maxC * 1.001) {
    throw new RangeError(`Charge current is too high: at most ${(capacityAh * chemistry.maxC).toFixed(2)} A for this battery`);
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
    minPackVolts: +(cells * chemistry.minCellVolts).toFixed(3),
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
      if (below >= 5) break;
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
