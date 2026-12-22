import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { Dps150, SimulatedSupply, csvFigure, parseProgram, quantity, runProgram, type Protections, type Sample, type Snapshot } from '@wattever/core';
import { HubClient, findHub } from './hub';
import { HubTransport } from './hub-transport';
import { serveMcp } from './mcp';
import { NodeSerialTransport, findPorts } from './node-serial';
import { version } from '../package.json';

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

For AI agents, with a page where you can watch and step in:
  mcp                        Serve the supply as MCP tools. An agent starts this itself
  serve                      Hold the supply and serve the page until you press Ctrl+C.
                             Agents and the commands above then share it
  call <tool> [json]         Use one tool, for agents without MCP. Try: call status

Options:
  --port <path>   Use this port instead of finding one
  --sim           Use the simulated supply
  --max-volts <n> Highest voltage agents may set, default 5
  --max-amps <n>  Highest current limit agents may set, default 1
  --keep-on       Leave the output on when the agent or "serve" ends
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

async function onlyPort(): Promise<string> {
  const ports = await findPorts();
  if (ports.length > 1) throw new Error(`Several supplies found, choose one with --port:\n${ports.join('\n')}`);
  if (!ports[0]) throw new Error('No supply found. Check that a data cable is in its micro-USB port, or try --sim.');
  return ports[0];
}

async function agents(command: 'mcp' | 'serve' | 'call', args: string[], values: { port?: string; sim?: boolean; 'max-volts': string; 'max-amps': string; 'keep-on'?: boolean }): Promise<void> {
  const [maxVolts, maxAmps] = [number(values['max-volts'], '--max-volts')!, number(values['max-amps'], '--max-amps')!];
  if (maxVolts < 0 || maxVolts > 30 || maxAmps < 0 || maxAmps > 5.1) throw new Error('--max-volts must be 0 to 30 and --max-amps 0 to 5.1');
  const simulated = values.sim ?? false;
  const client = new HubClient({
    simulated, maxVolts, maxAmps, keepOutput: values['keep-on'] ?? false,
    openTransport: async () => (simulated ? new SimulatedSupply() : new NodeSerialTransport(values.port ?? await onlyPort())),
  });
  if (command === 'call') {
    if (!args[0]) throw new Error('Usage: call <tool> [json]');
    const input: unknown = args[1] ? JSON.parse(args[1]) : {};
    // Without a running hub the output would go off again as soon as this command ends.
    if (!await findHub({ simulated })) throw new Error(`Start "wattever serve${simulated ? ' --sim' : ''}" first and leave it running. It holds the supply between calls.`);
    return console.log(JSON.stringify(await client.call(args[0], input), null, 2));
  }
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    void client.close().catch((error: Error) => { console.error(`${error.message}. The output may still be on.`); process.exitCode = 1; }).finally(() => process.exit());
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, close);
  if (command === 'serve') {
    if (await findHub({ simulated })) throw new Error('WattEver is already serving this supply.');
    const hub = await client.hub();
    await hub.bench.open().catch((error: Error) => console.error(`${error.message}\nWaiting: the next request tries again.`));
    console.log(`Watch and control: ${hub.url}\nAgents may use up to ${maxVolts} V and ${maxAmps} A. Press Ctrl+C to stop.`);
    return;
  }
  // The agent closes this when its session ends.
  process.stdin.on('end', close);
  process.stdin.on('close', close);
  onOutputClosed = close;
  await serveMcp(client, version);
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
      'max-volts': { type: 'string', default: '5' },
      'max-amps': { type: 'string', default: '1' },
      'keep-on': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, ...args] = positionals;
  if (values.help || !command) return console.log(HELP);
  if (command === 'ports') return console.log((await findPorts()).join('\n') || 'No supply found');
  if (command === 'mcp' || command === 'serve' || command === 'call') return agents(command, args, values);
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

  const hub = values.port ? null : await findHub({ simulated: values.sim ?? false });
  let path = values.port;
  if (!hub && !values.sim && !path) {
    path = await onlyPort();
  }
  const device = new Dps150(hub ? new HubTransport(hub) : values.sim ? new SimulatedSupply() : new NodeSerialTransport(path!));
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
