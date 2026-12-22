import { parseArgs } from 'node:util';
import { Dps150, SimulatedSupply, type Snapshot } from '@wattever/core';
import { NodeSerialTransport, findPorts } from './node-serial';

const HELP = `WattEver: control a DPS-150 or DPS-150P

Usage: wattever <command> [options]

  ports                      List connected supplies
  status                     Show settings and readings
  set [-v volts] [-i amps]   Change setpoints
  on | off                   Switch the output
  log [--seconds n]          Print readings as CSV

Options:
  --port <path>   Use this port instead of finding one
  --sim           Use the simulated supply
  --json          Print status as JSON
  --clear-trip    With "on": clear a tripped protection and switch on`;

function describe(s: Snapshot): string {
  return [
    `Output      ${s.output ? `ON (${s.mode})` : 'off'}`,
    `Protection  ${s.protection}`,
    `Setpoint    ${s.voltageSet.toFixed(3)} V  ${s.currentSet.toFixed(3)} A`,
    `Measured    ${s.voltage.toFixed(3)} V  ${s.current.toFixed(3)} A  ${s.power.toFixed(3)} W`,
    `Input       ${s.inputVoltage.toFixed(2)} V (max output ${s.maxVoltage.toFixed(2)} V)`,
    `Temperature ${s.temperature.toFixed(1)} C`,
  ].join('\n');
}

function number(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (value.trim() === '' || !Number.isFinite(parsed)) throw new Error(`${name} must be a number`);
  return parsed;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      volts: { type: 'string', short: 'v' },
      amps: { type: 'string', short: 'i' },
      seconds: { type: 'string' },
      port: { type: 'string' },
      sim: { type: 'boolean' },
      json: { type: 'boolean' },
      'clear-trip': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0];
  if (values.help || !command) return console.log(HELP);
  if (command === 'ports') return console.log((await findPorts()).join('\n') || 'No supply found');
  if (!['status', 'set', 'on', 'off', 'log'].includes(command)) throw new Error(`Unknown command: ${command}\n\n${HELP}`);

  const volts = number(values.volts, 'Voltage');
  const amps = number(values.amps, 'Current');
  const seconds = number(values.seconds, 'Seconds');
  if (command === 'set' && volts === undefined && amps === undefined) throw new Error('Give -v, -i or both');

  let path = values.port;
  if (!values.sim && !path) {
    const ports = await findPorts();
    if (ports.length > 1) throw new Error(`Several supplies found, choose one with --port:\n${ports.join('\n')}`);
    path = ports[0];
    if (!path) throw new Error('No supply found. Check the USB data cable, or try --sim.');
  }
  const device = new Dps150(values.sim ? new SimulatedSupply() : new NodeSerialTransport(path!));
  await device.connect();
  try {
    if (command === 'set') {
      // Lower the current limit before raising voltage, so the load never sees both high.
      if (amps !== undefined) await device.setCurrent(amps);
      if (volts !== undefined) await device.setVoltage(volts);
    }
    if (command === 'on') await device.setOutput(true, { clearTrip: values['clear-trip'] });
    if (command === 'off') await device.setOutput(false);
    if (command === 'log') {
      console.log('time,voltage,current,power');
      device.onSample((s) => console.log(`${new Date(s.time).toISOString()},${s.voltage.toFixed(4)},${s.current.toFixed(4)},${s.power.toFixed(4)}`));
      await new Promise<void>((resolve) => {
        process.once('SIGINT', resolve);
        if (seconds !== undefined) setTimeout(resolve, seconds * 1000);
        device.onState((state) => state.status === 'disconnected' && resolve());
      });
      if (device.state.lostReason) throw new Error(device.state.lostReason);
      return;
    }
    const snapshot = await device.refresh();
    console.log(values.json ? JSON.stringify({ ...device.state.info, ...snapshot }, null, 2) : describe(snapshot));
  } finally {
    await device.disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
