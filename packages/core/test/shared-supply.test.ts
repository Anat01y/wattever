import { afterEach, describe, expect, it } from 'vitest';
import {
  Cmd, Dps150, Reg, SharedSupply, SimulatedSupply, TripLatchedError, decodeSnapshot, encodeSnapshot, float32, sessionFrame, writeFrame,
  type Transport,
} from '../src';

const open: Dps150[] = [];
afterEach(async () => { for (const d of open.splice(0).reverse()) await d.disconnect(); });

async function pair(busy = { value: false, stopped: 0 }) {
  const supply = new SimulatedSupply({ kind: 'resistor', ohms: 10 }, 5);
  const desktop = new Dps150(supply, { gapMs: 0, replyTimeoutMs: 50, pollMs: 5 });
  await desktop.connect();
  let shared!: SharedSupply;
  const link: Transport = {
    label: 'remote',
    open: async (handlers) => {
      shared = new SharedSupply(desktop, (b) => queueMicrotask(() => handlers.onData(b)), {
        isBusy: () => busy.value, stopJob: () => { busy.stopped++; busy.value = false; },
      });
    },
    write: async (bytes) => shared.receive(bytes),
    close: async () => shared.close(),
  };
  const phone = new Dps150(link, { gapMs: 0, replyTimeoutMs: 50, pollMs: 5 });
  open.push(desktop, phone);
  await phone.connect();
  return { supply, desktop, phone, shared: () => shared, busy };
}

describe('SharedSupply', () => {
  it('round-trips a snapshot', async () => {
    const { desktop } = await pair();
    const s = desktop.state.snapshot!;
    expect(decodeSnapshot(encodeSnapshot(s))).toEqual(s);
  });

  it('gives a remote full manual control', async () => {
    const { supply, phone } = await pair();
    expect(phone.state.info?.model).toBe('DPS-150P');
    await phone.setVoltage(12);
    await phone.setCurrent(5.1);
    await phone.setPreset(5, { voltage: 7.5, current: 5.1 });
    await phone.setProtection('ocp', 4.2);
    await phone.setBrightness(3);
    await phone.setOutput(true);
    expect(supply.output).toBe(true);
    expect(phone.state.snapshot).toMatchObject({ voltageSet: 12, brightness: 3, output: true });
    await phone.setOutput(false);
    expect(supply.output).toBe(false);
  });

  it('drops out-of-range and unknown writes from a hostile remote', async () => {
    const { supply, shared } = await pair();
    const before = supply.received.filter((f) => f.cmd === Cmd.Write).length;
    shared().receive(sessionFrame(true));
    shared().receive(writeFrame(Reg.VoltageSet, float32(31)));
    shared().receive(writeFrame(Reg.VoltageSet, float32(NaN)));
    shared().receive(writeFrame(0x01, Uint8Array.of(1)));
    shared().receive(Uint8Array.of(0xf1, 0xc0, 0, 1, 1, 2)); // firmware-update command
    await new Promise((r) => setTimeout(r, 30));
    expect(supply.received.filter((f) => f.cmd === Cmd.Write)).toHaveLength(before);
    expect(supply.received.some((f) => (f.cmd as number) === 0xc0)).toBe(false);
  });

  it('needs acknowledgement on the remote after a trip', async () => {
    const { supply, desktop, phone } = await pair();
    supply.protection = 2;
    await desktop.refresh();
    await expect(phone.setOutput(true)).rejects.toThrow(TripLatchedError);
    expect(supply.output).toBe(false);
  });

  it('ignores remote changes during a job, but switch-off always works', async () => {
    const { supply, desktop, phone, busy } = await pair();
    await desktop.setOutput(true);
    busy.value = true;
    await expect(phone.setVoltage(9)).rejects.toThrow(/did not accept/);
    expect(desktop.state.snapshot!.voltageSet).toBe(5);
    await phone.setOutput(false);
    expect(busy.stopped).toBe(1);
    expect(supply.output).toBe(false);
  });

  it('leaves the output alone when the remote disconnects', async () => {
    const { supply, desktop, phone } = await pair();
    await phone.setOutput(true);
    await phone.disconnect();
    expect(supply.output).toBe(true);
    expect(desktop.state.status).toBe('connected');
  });
});
