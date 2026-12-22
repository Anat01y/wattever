import { afterEach, describe, expect, it } from 'vitest';
import { Cmd, Dps150, Reg, SimulatedSupply, TripLatchedError, type SimulatedLoad } from '../src';

const open: Dps150[] = [];
async function connected(load?: SimulatedLoad) {
  const supply = new SimulatedSupply(load, 5);
  const device = new Dps150(supply, { gapMs: 1, replyTimeoutMs: 20, pollMs: 5 });
  open.push(device);
  await device.connect();
  return { supply, device };
}
const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(check()).toBe(true);
};
afterEach(async () => {
  await Promise.all(open.splice(0).map((d) => d.disconnect()));
});

describe('Dps150', () => {
  it('connects without writing anything', async () => {
    const { supply, device } = await connected();
    expect(device.state.info).toEqual({ model: 'DPS-150P', hardware: 'V1.0', firmware: 'V1.6' });
    expect(supply.received.some((f) => f.cmd === Cmd.Write)).toBe(false);
  });

  it('rejects out-of-range values before they reach the supply', async () => {
    const { supply, device } = await connected();
    for (const volts of [31, -1, NaN, Infinity]) await expect(device.setVoltage(volts)).rejects.toThrow(RangeError);
    await expect(device.setCurrent(6)).rejects.toThrow(RangeError);
    expect(supply.received.some((f) => f.cmd === Cmd.Write)).toBe(false);
  });

  it('enforces the user\'s safe limits on setpoints and on switching on', async () => {
    const { supply, device } = await connected();
    device.guard = { voltage: 5.1, current: 1 };
    await expect(device.setVoltage(12)).rejects.toThrow(/above your safe limit of 5.1 V/);
    await device.setVoltage(5.1);
    await device.setCurrent(1);
    device.guard = { voltage: 3.3, current: 1 };
    await expect(device.setOutput(true)).rejects.toThrow(/safe limit/);
    expect(supply.output).toBe(false);
    device.guard = { voltage: null, current: null };
    await device.setOutput(true);
    device.guard = { voltage: 1, current: 0.1 };
    await device.setOutput(false); // Switching off is never blocked.
    expect(supply.output).toBe(false);
  });

  it('retries a dropped setpoint', async () => {
    const { supply, device } = await connected();
    let drops = 1;
    supply.dropFrame = (f) => f.cmd === Cmd.Write && drops-- > 0;
    await device.setVoltage(12);
    expect(device.state.snapshot!.voltageSet).toBe(12);
  });

  it('reports CV and CC readings', async () => {
    const { supply, device } = await connected({ kind: 'resistor', ohms: 10 });
    await device.setOutput(true);
    expect(device.state.snapshot).toMatchObject({ mode: 'CV', voltage: 5, current: 0.5 });
    supply.load = { kind: 'resistor', ohms: 1 };
    await until(() => device.state.snapshot!.mode === 'CC');
    await until(() => device.state.snapshot!.current === 1);
  });

  it('needs acknowledgement to switch on after a trip', async () => {
    const { supply, device } = await connected({ kind: 'resistor', ohms: 10 });
    supply.protection = 2;
    await expect(device.setOutput(true)).rejects.toThrow(TripLatchedError);
    expect(supply.output).toBe(false);
    await device.setOutput(true, { clearTrip: true });
    expect(supply.output).toBe(true);
  });

  it('never repeats switch-on when the output trips at once', async () => {
    const { supply, device } = await connected({ kind: 'resistor', ohms: 1 });
    await device.setProtection('ocp', 0.5);
    await expect(device.setOutput(true)).rejects.toThrow(/tripped immediately: OCP/);
    const switchOns = supply.received.filter((f) => f.cmd === Cmd.Write && f.reg === Reg.Output);
    expect(switchOns).toHaveLength(1);
  });

  it('retries switch-off', async () => {
    const { supply, device } = await connected();
    await device.setOutput(true);
    let drops = 2;
    supply.dropFrame = (f) => f.cmd === Cmd.Write && drops-- > 0;
    await device.setOutput(false);
    expect(supply.output).toBe(false);
  });

  it('leaves the output alone on disconnect unless asked, and closes the session', async () => {
    const { supply, device } = await connected();
    await device.setOutput(true);
    await device.disconnect();
    expect(supply.output).toBe(true);
    expect(supply.received.at(-1)).toMatchObject({ cmd: Cmd.Session, data: Uint8Array.of(0) });
    await device.connect();
    await device.disconnect({ outputOff: true });
    expect(supply.output).toBe(false);
  });

  it('unlocks the front panel between exchanges in panel mode', async () => {
    const { supply, device } = await connected({ kind: 'resistor', ohms: 10 });
    const sessionIsOpen = () => supply.received.findLast((f) => f.cmd === Cmd.Session)!.data[0] === 1;
    expect(sessionIsOpen()).toBe(true);
    await device.setPanelMode(true);
    const samples: number[] = [];
    device.onSample((s) => samples.push(s.voltage));
    await device.setOutput(true);
    await device.setVoltage(7);
    expect(sessionIsOpen()).toBe(false);
    expect(supply.output).toBe(true); // Closing a session leaves the output alone.
    await device.refresh();
    expect(samples.at(-1)).toBe(7);
    await device.setPanelMode(false);
    await device.refresh();
    expect(sessionIsOpen()).toBe(true);
  });

  it('reports a pulled cable and rejects later commands', async () => {
    const { supply, device } = await connected();
    supply.unplug();
    expect(device.state).toMatchObject({ status: 'disconnected', lostReason: 'Device unplugged' });
    await expect(device.setVoltage(5)).rejects.toThrow('Not connected');
  });
});
