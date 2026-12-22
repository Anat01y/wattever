// Bugs found in review, each reproduced before it was fixed. Several use real timings, so they run side by side.
import { describe, expect, it } from 'vitest';
import { Cmd, Dps150, quiet, Recording, Reg, SharedSupply, SimulatedSupply, planCharge, runCharge, runProgram, readFloat, float32, sessionFrame, writeFrame, type Clock, type SimulatedLoad, type Transport } from '../src';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function rig(load: SimulatedLoad, writeMs = 0) {
  const supply = new SimulatedSupply(load, 1e9);
  const device = new Dps150(supply, { gapMs: 0, replyTimeoutMs: 20, pollMs: 1e8 });
  await device.connect();
  let now = 0;
  const w = supply.write.bind(supply);
  supply.write = async (b) => { now += writeMs; return w(b); };
  const clock: Clock = { now: () => now, sleep: async (ms) => { now += ms; supply.tick(ms / 1000); if (device.state.status === 'connected') await device.refresh(); } };
  return { supply, device, clock, signal: new AbortController().signal };
}
const R10 = { kind: 'resistor', ohms: 10 } as const;
const liIon = { chemistry: 'li-ion', cells: 1, capacityAh: 0.2, chargeAmps: 0.1 } as const;
const cell = (charge: number) => ({ kind: 'battery', emptyVolts: 3, fullVolts: 4.2, ohms: 0.1, capacityAh: 0.2, charge }) as const;
const ons = (s: SimulatedSupply) => s.received.filter((f) => f.cmd === Cmd.Write && f.reg === Reg.Output && f.data[0] === 1).length;

describe.concurrent('regressions', () => {
for (const [panel, delay] of [[false, 30], [true, 120], [true, 200]] as const)
it(`double press never clears trip panel=${panel} ${delay}ms (default timings)`, async () => {
  const supply = new SimulatedSupply({ kind: 'resistor', ohms: 1 });
  const d = new Dps150(supply); await d.connect(); await d.setProtection('ocp', 0.5);
  if (panel) await d.setPanelMode(true);
  const a = d.setOutput(true).catch((e) => e.message); await wait(delay);
  const b = d.setOutput(true).catch((e) => e.message);
  await Promise.all([a, b]);
  const n = ons(supply); await d.disconnect(); expect(n).toBe(1);
}, 20000);

it('later setpoint wins (default timings)', async () => {
  const supply = new SimulatedSupply(R10); const d = new Dps150(supply); await d.connect();
  const a = d.setVoltage(12); await wait(30); const b = d.setVoltage(3.3); await Promise.all([a, b]);
  const v = d.state.snapshot!.voltageSet; await d.disconnect(); expect(v).toBeCloseTo(3.3);
});

it('phone cannot clear a trip it never saw', async () => {
  const supply = new SimulatedSupply(R10);
  const desk = new Dps150(supply); await desk.connect(); await desk.setPanelMode(true);
  let sh!: SharedSupply;
  const link: Transport = { label: 'r', open: async (h) => { sh = new SharedSupply(desk, (b) => queueMicrotask(() => h.onData(b)), { isBusy: () => false, stopJob() {} }); }, write: async (b) => sh.receive(b), close: async () => sh.close() };
  const phone = new Dps150(link); await phone.connect();
  supply.protection = 2; // front panel use tripped OCP since the last 2 s poll
  const r = await phone.setOutput(true).then(() => 'resolved', (e) => e.name);
  const out = supply.output; await phone.disconnect(); await desk.disconnect();
  expect(r).not.toBe('resolved'); expect(out).toBe(false);
}, 10000);

it('panel mode survives one dropped session-open frame', async () => {
  const supply = new SimulatedSupply(R10);
  const d = new Dps150(supply, { gapMs: 1, replyTimeoutMs: 50, pollMs: 50, panelPollMs: 50 }); await d.connect(); await d.setPanelMode(true);
  let n = 1; supply.dropFrame = (f) => f.cmd === Cmd.Session && f.data[0] === 1 && n-- > 0;
  await wait(600); const s = { ...d.state }; await d.disconnect();
  expect([s.status, s.lostReason]).toEqual(['connected', null]);
});

it('ramp reaches its target', async () => {
  const bad: string[] = [];
  for (const seconds of [2, 3, 5, 8, 10, 20, 30, 60]) {
    const { device, clock, signal } = await rig(R10, 50);
    await runProgram(device, { name: '', repeat: 1, stop: {}, steps: [{ kind: 'ramp', quantity: 'voltage', from: 1, to: 5, seconds }] }, signal, { clock });
    const v = device.state.snapshot!.voltageSet; if (Math.abs(v - 5) > 0.002) bad.push(`${seconds}s ends at ${v.toFixed(3)}`);
  }
  expect(bad).toEqual([]);
});
it('ramp reaches its target, real clock & default timings', async () => {
  const bad: string[] = [];
  await Promise.all([2, 2.2, 2.5, 2.8, 3, 3.3].map(async (seconds) => {
    const d = new Dps150(new SimulatedSupply(R10)); await d.connect();
    await runProgram(d, { name: '', repeat: 1, stop: {}, steps: [{ kind: 'ramp', quantity: 'voltage', from: 1, to: 5, seconds }] }, new AbortController().signal);
    const v = d.state.snapshot!.voltageSet; await d.disconnect(); if (Math.abs(v - 5) > 0.002) bad.push(`${seconds}s ends at ${v.toFixed(3)}`);
  }));
  expect(bad).toEqual([]);
}, 30000);

it('Ah stop works with metering off', async () => {
  const { supply, device, clock, signal } = await rig(R10); await device.setMetering(false);
  const o = await runProgram(device, { name: '', repeat: 1, stop: { ampHours: 0.01 }, steps: [{ kind: 'output', on: true }, { kind: 'set', voltage: 10, current: 2, seconds: 600 }] }, signal, { clock });
  void supply; expect(o.reason).toBe('stopped');
});

it('set step never has both old V and new I', async () => {
  const { supply, device, clock, signal } = await rig({ kind: 'resistor', ohms: 2 });
  let v = 5, i = 1; const seen: string[] = [];
  const w = supply.write.bind(supply);
  supply.write = async (b) => { await w(b); const f = supply.received.at(-1)!; if (f.cmd === Cmd.Write && f.data.length === 4) { if (f.reg === Reg.VoltageSet) v = readFloat(f.data); if (f.reg === Reg.CurrentSet) i = readFloat(f.data); seen.push(`${v.toFixed(1)}V/${i.toFixed(1)}A meas ${supply.measured.current.toFixed(1)}A`); } };
  await runProgram(device, { name: '', repeat: 1, stop: {}, steps: [{ kind: 'set', voltage: 12, current: 0.1, seconds: 1 }, { kind: 'output', on: true }, { kind: 'set', voltage: 3, current: 5, seconds: 1 }] }, signal, { clock });
  expect(seen.filter((s) => s.startsWith('12.0V/5.0A'))).toEqual([]);
});

it('trip on last ramp point is reported', async () => {
  const { supply, device, clock, signal } = await rig(R10); await device.setProtection('ocp', 0.49);
  const r = await runProgram(device, { name: '', repeat: 1, stop: {}, steps: [{ kind: 'set', voltage: 1, current: 2, seconds: 0 }, { kind: 'output', on: true }, { kind: 'ramp', quantity: 'voltage', from: 1, to: 5, seconds: 10 }] }, signal, { clock }).catch((e) => e.message);
  expect([r, supply.protection]).toEqual(['OCP protection tripped', 2]);
});

it('cancelled charge never energises', async () => {
  const { supply, device, clock } = await rig(cell(0.3)); const a = new AbortController();
  const o = await runCharge(device, planCharge(liIon, 19.5), a.signal, { clock, onPhase: () => a.abort() });
  expect([o.reason, ons(supply)]).toEqual(['cancelled', 0]);
});

it('battery removed mid-charge is not full', async () => {
  const { supply, device, clock, signal } = await rig(cell(0.3)); let t = 0;
  const o = await runCharge(device, planCharge(liIon, 19.5), signal, { clock: { now: clock.now, sleep: async (ms, s) => { if (++t === 60) supply.load = { kind: 'open' }; await clock.sleep(ms, s); } } }).catch((e) => e.message);
  expect(o).not.toEqual({ reason: 'full' });
});

it('1 mV change with dropped frame', async () => {
  const { supply, device } = await rig(R10); supply.dropFrame = (f) => f.cmd === Cmd.Write;
  await expect(device.setVoltage(5.001)).rejects.toThrow();
});

it('recording survives clock stepping back', () => {
  const r = new Recording(); const s = { voltage: 1, current: 1, power: 1 };
  for (let i = 0; i < 100; i++) r.add({ time: 1e12 + i * 500, ...s });
  for (let i = 0; i < 100; i++) r.add({ time: 1e12 - 60_000 + i * 500, ...s });
  expect(r.length).toBe(200);
});
it('queued frames from a phone stop when sharing ends', async () => {
  const supply = new SimulatedSupply(R10, 1e8);
  const desk = new Dps150(supply, { gapMs: 1, replyTimeoutMs: 50, pollMs: 1e8 }); await desk.connect();
  const shared = new SharedSupply(desk, () => {}, { isBusy: () => false, stopJob() {} });
  shared.receive(sessionFrame(true));
  for (let i = 0; i < 20; i++) shared.receive(writeFrame(Reg.Brightness, Uint8Array.of(i % 10)));
  shared.receive(sessionFrame(true));
  shared.receive(writeFrame(Reg.VoltageSet, float32(30)));
  shared.receive(writeFrame(Reg.Output, Uint8Array.of(1)));
  await wait(20); shared.close(); await wait(400);
  await desk.refresh();
  expect([supply.output, desk.state.snapshot!.voltageSet]).not.toContain(30); expect(supply.output).toBe(false);
  await desk.disconnect();
});
});

it('treats idle noise as zero, also in the power of a connected battery', async () => {
  expect(quiet(0.146e-6, 0.56e-6)).toEqual({ current: 0, power: 0 });
  expect(quiet(8.3e-6, 25e-6)).toEqual({ current: 8.3e-6, power: 25e-6 });
  const supply = new SimulatedSupply({ kind: 'open' }, 50); const device = new Dps150(supply, { gapMs: 0 }); await device.connect();
  const seen: number[][] = []; device.onSample((s) => seen.push([s.current, s.power]));
  Object.defineProperty(supply, 'measured', { get: () => ({ voltage: 3.843, current: 0.146e-6, power: 0.56e-6 }), set() {} });
  await new Promise((r) => setTimeout(r, 200)); const s = await device.refresh(); await device.disconnect();
  expect(seen.length).toBeGreaterThan(1); expect([...seen.flat(), s.current, s.power].every((v) => v === 0)).toBe(true); expect(s.voltage).toBeCloseTo(3.843);
});
