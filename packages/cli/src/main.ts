import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { Dps150, SimulatedSupply, csvFigure, parseProgram, quantity, runProgram, type Protections, type Sample, type Snapshot } from '@wattever/core';
import { NodeSerialTransport, findPorts } from './node-serial';

const HELP = `WattEver: control a DPS-150 or DPS-150P

Usage: wattever <command> [options]

  ports                      List connected supplies
  status                     Show settings and readings
  set [-v volts] [-i amps]   Change setpoints
  on | off                   Switch the output
  log [--seconds n]          Print readings as CSV
  run <program.json>         Run a program exported from the app
  protect <name> <value>     Set ovp, ocp, opp, otp or lvp
  preset <1-6> [-v] [-i]     Change a preset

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
    `Measured    ${s.voltage.toFixed(3)} V  ${quantity(s.current, 'A').join(' ')}  ${quantity(s.power, 'W').join(' ')}`,
    `Input       ${s.inputVoltage.toFixed(2)} V (max output ${s.maxVoltage.toFixed(2)} V)`,
    `Temperature ${s.temperature.toFixed(1)} C`,
  ].join('\n');
}

let onOutputClosed: () => void = () => undefined;
const csv = (s: Sample) => `${new Date(s.time).toISOString()},${s.voltage.toFixed(4)},${csvFigure(s.current)},${csvFigure(s.power)}`;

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
  const [command, ...args] = positionals;
  if (values.help || !command) return console.log(HELP);
  if (command === 'ports') return console.log((await findPorts()).join('\n') || 'No supply found');
  if (!['status', 'set', 'on', 'off', 'log', 'run', 'protect', 'preset'].includes(command)) throw new Error(`Unknown command: ${command}\n\n${HELP}`);

  const volts = number(values.volts, 'Voltage');
  const amps = number(values.amps, 'Current');
  const seconds = number(values.seconds, 'Seconds');
  if ((command === 'set' || command === 'preset') && volts === undefined && amps === undefined) throw new Error('Give -v, -i or both');

  // Check arguments before connecting, so a typo never reaches the supply.
  const names: (keyof Protections)[] = ['ovp', 'ocp', 'opp', 'otp', 'lvp'];
  const protection = names.find((name) => name === args[0]);
  const level = number(args[1], 'Protection value');
  if (command === 'protect' && (!protection || level === undefined)) throw new Error(`Usage: protect <${names.join('|')}> <value>`);
  const slot = Number(args[0]) - 1;
  if (command === 'preset' && !(Number.isInteger(slot) && slot >= 0 && slot < 6)) throw new Error('Usage: preset <1-6> [-v volts] [-i amps]');
  if (command === 'run' && !args[0]) throw new Error('Usage: run <program.json>');
  const program = command === 'run' ? parseProgram(await readFile(args[0]!, 'utf8')) : null;

  // Longer timers overflow and fire at once.
  if (seconds !== undefined && (seconds < 0 || seconds > 2_000_000)) throw new Error('Seconds must be 0 to 2000000');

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
      if (volts !== undefined && amps !== undefined) await device.setBoth(volts, amps);
      else if (volts !== undefined) await device.setVoltage(volts);
      else await device.setCurrent(amps!);
    }
    if (command === 'on') await device.setOutput(true, { clearTrip: values['clear-trip'] });
    if (command === 'off') await device.setOutput(false);
    if (command === 'protect') await device.setProtection(protection!, level!);
    if (command === 'preset') {
      const old = device.state.snapshot!.presets[slot]!;
      await device.setPreset(slot, { voltage: volts ?? +old.voltage.toFixed(4), current: amps ?? +old.current.toFixed(4) });
    }
    if (program) {
      const abort = new AbortController();
      const stop = () => abort.abort();
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      onOutputClosed = stop;
      console.log('time,voltage,current,power');
      device.onSample((s) => console.log(csv(s)));
      const outcome = await runProgram(device, program, abort.signal);
      console.error(`${program.name}: ${outcome.reason}${outcome.reason === 'stopped' ? ` (${outcome.detail})` : ''}. The output is off.`);
      if (outcome.reason !== 'finished') process.exitCode = 3;
      return;
    }
    if (command === 'log') {
      console.log('time,voltage,current,power');
      device.onSample((s) => console.log(csv(s)));
      await new Promise<void>((resolve) => {
        process.once('SIGINT', resolve);
        process.once('SIGTERM', resolve);
        onOutputClosed = resolve;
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

// The reader went away, as in `log | head`. Finish properly so the front panel unlocks.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EPIPE') throw error;
  onOutputClosed();
});

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
