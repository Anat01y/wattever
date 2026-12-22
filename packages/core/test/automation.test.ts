import { afterEach, describe, expect, it } from 'vitest';
import {
  Dps150, SimulatedSupply, planCharge, runCharge, runProgram, sweepPoints, validateProgram,
  type Clock, type Program, type SimulatedLoad,
} from '../src';

const open: Dps150[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((d) => d.disconnect())); });

/** Simulated time: each sleep advances the electrical model at once, then re-reads it. */
async function rig(load: SimulatedLoad) {
  const supply = new SimulatedSupply(load, 1e9);
  const device = new Dps150(supply, { gapMs: 0, replyTimeoutMs: 20, pollMs: 1e8 });
  open.push(device);
  await device.connect();
  let now = 0;
  const clock: Clock = {
    now: () => now,
    sleep: async (ms) => {
      now += ms;
      supply.tick(ms / 1000);
      if (device.state.status === 'connected') await device.refresh();
    },
  };
  return { supply, device, clock, signal: new AbortController().signal };
}
const program = (change: Partial<Program>): Program => ({ name: 't', repeat: 1, stop: {}, steps: [], ...change });
const resistor = { kind: 'resistor', ohms: 10 } as const;
const cell = (charge: number) => ({ kind: 'battery', emptyVolts: 3, fullVolts: 4.2, ohms: 0.1, capacityAh: 0.2, charge }) as const;
const liIon = { chemistry: 'li-ion', cells: 1, capacityAh: 0.2, chargeAmps: 0.1 } as const;

describe('programs', () => {
  it('computes sweep points in both directions and always includes the end', () => {
    expect(sweepPoints(0, 1, 0.25)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(sweepPoints(1, 0, 0.4)).toEqual([1, 0.6, 0.2, 0]);
    expect(sweepPoints(2, 2, 1)).toEqual([2]);
    expect(() => sweepPoints(0, 1, 0)).toThrow(RangeError);
  });

  it('rejects a bad step before touching the supply', async () => {
    const { supply, device, signal } = await rig(resistor);
    const sent = supply.received.length;
    const bad = program({ steps: [{ kind: 'output', on: true }, { kind: 'set', voltage: 31, current: 1, seconds: 1 }] });
    expect(() => validateProgram(bad)).toThrow(/Step 2: Voltage must be 0 to 30 V/);
    await expect(runProgram(device, bad, signal)).rejects.toThrow(/Step 2/);
    expect(supply.received.length).toBe(sent);
  });

  it('runs steps, ramps and loops, then turns off', async () => {
    const { supply, device, clock, signal } = await rig(resistor);
    const cycles = new Set<number>();
    const outcome = await runProgram(device, program({
      repeat: 2,
      steps: [
        { kind: 'set', voltage: 1, current: 1, seconds: 0 }, { kind: 'output', on: true },
        { kind: 'ramp', quantity: 'voltage', from: 1, to: 5, seconds: 4 },
      ],
    }), signal, { clock, onProgress: (p) => cycles.add(p.cycle) });
    expect(outcome).toEqual({ reason: 'finished' });
    expect(device.state.snapshot!.voltageSet).toBe(5);
    expect([...cycles]).toEqual([0, 1]);
    expect(supply.output).toBe(false);
  });

  it.each([
    ['a stop condition', { currentAbove: 0.4 }, undefined, /Current went above 0.4 A/],
    ['time', { seconds: 10 }, undefined, /Total time reached/],
  ])('ends with the output off on %s', async (_n, stop, _x, detail) => {
    const { supply, device, clock, signal } = await rig(resistor);
    const outcome = await runProgram(device, program({
      stop, steps: [{ kind: 'output', on: true }, { kind: 'sweep', quantity: 'voltage', from: 1, to: 9, step: 0.1, dwellSeconds: 1 }],
    }), signal, { clock });
    expect(outcome).toMatchObject({ reason: 'stopped', detail: expect.stringMatching(detail) });
    expect(supply.output).toBe(false);
  });

  it('turns off when cancelled', async () => {
    const { supply, device, clock } = await rig(resistor);
    const abort = new AbortController();
    const outcome = await runProgram(device, program({
      steps: [{ kind: 'output', on: true }, { kind: 'set', voltage: 5, current: 1, seconds: 100 }],
    }), abort.signal, { clock, onProgress: (p) => p.elapsedSeconds > 5 && abort.abort() });
    expect(outcome).toEqual({ reason: 'cancelled' });
    expect(supply.output).toBe(false);
  });

  it('fails on a protection trip and leaves it latched', async () => {
    const { supply, device, clock, signal } = await rig(resistor);
    await device.setProtection('ocp', 0.6);
    await expect(runProgram(device, program({
      repeat: 3, steps: [{ kind: 'output', on: true }, { kind: 'set', voltage: 9, current: 1, seconds: 5 }],
    }), signal, { clock })).rejects.toThrow(/OCP/);
    expect(supply).toMatchObject({ output: false, protection: 2 });
  });

  it('warns that the output may still be on when the link drops', async () => {
    const { supply, device, clock, signal } = await rig(resistor);
    await expect(runProgram(device, program({
      steps: [{ kind: 'output', on: true }, { kind: 'set', voltage: 5, current: 1, seconds: 100 }],
    }), signal, { clock, onProgress: (p) => { if (p.elapsedSeconds > 5) supply.unplug(); } })).rejects.toThrow(/MAY STILL BE ON/);
    expect(supply.output).toBe(true);
  });
});

describe('charging', () => {
  it('plans safe limits', () => {
    expect(planCharge(liIon, 19.5)).toMatchObject({ voltage: 4.2, current: 0.1, cutoffAmps: 0.02, minPackVolts: 2.5 });
    expect(() => planCharge({ ...liIon, chargeAmps: 0.5 }, 19.5)).toThrow(/too high/);
    expect(() => planCharge({ ...liIon, cells: 6 }, 19.5)).toThrow(/needs 25.2 V/);
    expect(planCharge({ chemistry: 'nimh', cells: 4, capacityAh: 2, chargeAmps: 0.2 }, 19.5).cutoffAmps).toBeNull();
  });

  it('charges faster than 1C only once accepted, only lithium, and never a nearly empty cell', () => {
    const pack = { chemistry: 'li-ion', cells: 1, capacityAh: 1, chargeAmps: 2 } as const;
    expect(() => planCharge(pack, 19.5)).toThrow('at most 1.00 A');
    expect(planCharge({ ...pack, allowFast: true }, 19.5)).toMatchObject({ current: 2, voltage: 4.2, minPackVolts: 3, maxAmpHours: 1.2, maxSeconds: 7200 });
    expect(planCharge({ ...pack, chemistry: 'lifepo4', cells: 2, allowFast: true }, 19.5).minPackVolts).toBe(5);
    expect(planCharge({ ...pack, chargeAmps: 1, allowFast: true }, 19.5).minPackVolts).toBe(2.5);
    expect(() => planCharge({ ...pack, capacityAh: 0.5, chargeAmps: 2.6, allowFast: true }, 19.5)).toThrow('at most 2.50 A');
    expect(() => planCharge({ ...pack, chargeAmps: 5.2, allowFast: true }, 19.5)).toThrow(/at most 5.1 A/);
    for (const [chemistry, most] of [['nimh', '0.10'], ['lead-acid', '0.30']] as const) {
      expect(() => planCharge({ ...pack, chemistry, allowFast: true }, 19.5)).toThrow(`at most ${most} A`);
    }
  });

  it('charges a cell through CC and CV, then turns off', async () => {
    const { supply, device, clock, signal } = await rig(cell(0.3));
    const phases: string[] = [];
    const outcome = await runCharge(device, planCharge(liIon, 19.5), signal, { clock, onPhase: (p) => phases.push(p) });
    expect(outcome).toEqual({ reason: 'full' });
    expect(phases).toEqual(['checking', 'charging', 'topping up']);
    expect(supply.load.kind === 'battery' && supply.load.charge).toBeGreaterThan(0.98);
    expect(supply.output).toBe(false);
  }, 20_000);

  it('runs an accepted 2C charge to full, and refuses it for a nearly empty cell', async () => {
    const fast = { ...liIon, chargeAmps: 0.4, allowFast: true };
    const full = await rig(cell(0.4));
    expect(await runCharge(full.device, planCharge(fast, 19.5), full.signal, { clock: full.clock })).toEqual({ reason: 'full' });
    expect(full.supply.load.kind === 'battery' && full.supply.load.charge).toBeGreaterThan(0.95);
    expect(full.supply.output).toBe(false);
    const empty = await rig({ ...cell(0), emptyVolts: 2.7 });
    await expect(runCharge(empty.device, planCharge(fast, 19.5), empty.signal, { clock: empty.clock })).rejects.toThrow(/below the safe minimum of 3 V/);
    expect(empty.supply.output).toBe(false);
  }, 20_000);

  it.each([
    ['no battery', { kind: 'open' } as SimulatedLoad, 1, /No battery/],
    ['a short circuit', { kind: 'resistor', ohms: 1 } as SimulatedLoad, 1, /below the safe minimum/],
    ['too few cells for the setting', cell(0.5) as SimulatedLoad, 2, /below the safe minimum/],
  ])('refuses %s', async (_n, load, cells, message) => {
    const { supply, device, clock, signal } = await rig(load);
    await expect(runCharge(device, planCharge({ ...liIon, cells }, 19.5), signal, { clock })).rejects.toThrow(message);
    expect(supply.output).toBe(false);
  });

  it('stops at the safety limit when a battery never fills', async () => {
    const { supply, device, clock, signal } = await rig({ ...cell(0.3), capacityAh: 100 });
    const outcome = await runCharge(device, planCharge(liIon, 19.5), signal, { clock });
    expect(outcome).toMatchObject({ reason: 'limit' });
    expect(supply.output).toBe(false);
  }, 20_000);
});
