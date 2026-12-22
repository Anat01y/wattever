import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Dps150, SimulatedSupply, type SimulatedLoad, type Transport, type TransportHandlers } from '@wattever/core';
import { WebSocket } from 'ws';
import { Hub, HubClient, UI, findHub, type HubOptions } from '../src/hub';
import { HubTransport } from '../src/hub-transport';

const undo: (() => unknown)[] = [];
afterEach(async () => { for (const f of undo.splice(0).reverse()) await f(); });

const folder = () => { const dir = mkdtempSync(join(tmpdir(), 'wattever-')); undo.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };
async function rig(load: SimulatedLoad = { kind: 'resistor', ohms: 10 }) {
  const supply = new SimulatedSupply(load, 100);
  const options: HubOptions = { openTransport: async () => supply, maxVolts: 5, maxAmps: 1, simulated: true, keepOutput: false, stateDir: folder(), port: 0 };
  const hub = new Hub(options);
  await hub.start();
  undo.push(() => hub.close());
  const call = (name: string, args: object = {}) => hub.call(name, args) as Promise<any>;
  return { supply, hub, call, options };
}

/** The person's browser page. */
class Page implements Transport {
  readonly label = 'page'; actions: string[] = []; proposal: any = null; ws!: WebSocket;
  constructor(readonly hub: Hub, readonly code = hub.code, readonly origin = new URL(hub.url).origin) {}
  open(h: TransportHandlers) {
    return new Promise<void>((resolve, reject) => {
      const ws = this.ws = new WebSocket(`${new URL(this.hub.url).origin.replace('http', 'ws')}/ws`, { origin: this.origin });
      ws.on('open', () => ws.send(this.code)); ws.on('error', reject); ws.on('close', () => { reject(new Error('closed')); h.onLost('closed'); });
      ws.on('message', (data, binary) => {
        if (binary) h.onData(new Uint8Array(data as Buffer));
        else if (String(data) === 'ok') resolve();
        else if (String(data) === 'wrong') reject(new Error('wrong'));
        else { const m = JSON.parse(String(data)); if ('proposal' in m) this.proposal = m.proposal; else this.actions.push(m.text); }
      });
    });
  }
  async write(b: Uint8Array) { this.ws.send(b); }
  async close() { this.ws.close(); }
  answer(allow: boolean, fast = false) { this.ws.send(JSON.stringify({ charge: this.proposal.id, allow, fast })); }
}

it('lets an agent set, switch, measure and read microamps', async () => {
  const { supply, call } = await rig({ kind: 'resistor', ohms: 100_000 });
  expect(await call('status')).toMatchObject({ output: 'off', trip: null, notes: [], agent_limits: { volts: 5, amps: 1 }, monitor_url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/#\d{6}$/) });
  expect(await call('set', { volts: 3.3, amps: 0.1 })).toMatchObject({ set: { volts: 3.3, amps: 0.1 }, output: 'off' });
  expect(await call('output', { on: true })).toMatchObject({ output: 'on', mode: 'constant voltage' });
  const m = await call('measure', { seconds: 1, points: 5 });
  expect(m.amps.average).toBeCloseTo(33e-6, 7); expect(m.samples.rows.length).toBeLessThanOrEqual(5);
  expect(await call('output', { on: false })).toMatchObject({ output: 'off' }); expect(supply.output).toBe(false);
}, 15_000);

it('refuses what could do damage', async () => {
  const { supply, call } = await rig({ kind: 'battery', emptyVolts: 3, fullVolts: 4.2, ohms: 0.1, capacityAh: 1, charge: 0.5 });
  await expect(call('set', { volts: 12 })).rejects.toThrow(/limit the person set for agents: 5 V, 1 A/);
  await expect(call('set', { volts: 'x' })).rejects.toThrow(/volts/);
  await expect(call('run_program', { steps: [{ kind: 'ramp', quantity: 'voltage', from: 1, to: 9, seconds: 1 }] })).rejects.toThrow(/limit the person set/);
  await new Promise((r) => setTimeout(r, 1200));
  await expect(call('output', { on: true })).rejects.toThrow(/terminals carry 3\.600 V/);
  await expect(call('run_program', { steps: [{ kind: 'output', on: true }] })).rejects.toThrow(/terminals carry/);
  expect((await call('status')).notes[0]).toMatch(/battery or another source/); expect(supply.output).toBe(false);
  expect(await call('output', { on: true, source_connected_ok: true })).toMatchObject({ output: 'on' });
}, 15_000);

it('will not switch on above its limit when the supply was already set higher', async () => {
  const { supply, call, options } = await rig();
  options.maxVolts = 5; await call('status'); const own = new Dps150(supply); void own;
  await call('set', { volts: 5 }); (supply as any).floats.set(0xc1, 12);
  await expect(call('output', { on: true })).rejects.toThrow(/above your safe limit of 5 V.*Only the person can raise it/); expect(supply.output).toBe(false);
}, 10_000);

it('shows the person what the agent does and lets them stop it', async () => {
  const { supply, hub, call } = await rig();
  await call('set', { volts: 5, amps: 1 });
  const page = new Page(hub); const person = new Dps150(page); await person.connect(); undo.push(() => person.disconnect());
  const running = call('run_program', { name: 'Hold', steps: [{ kind: 'output', on: true }, { kind: 'set', voltage: 2, current: 1, seconds: 30 }] });
  await new Promise((r) => setTimeout(r, 2500));
  expect(person.state.snapshot).toMatchObject({ output: true }); expect(person.state.snapshot!.voltageSet).toBeCloseTo(2);
  await person.setOutput(false);
  expect(await running).toMatchObject({ program: expect.stringMatching(/cancelled|switched off outside/), output: 'off' });
  expect(supply.output).toBe(false);
  expect(page.actions).toEqual(expect.arrayContaining(['Set 5 V, 1 A limit', expect.stringContaining('Program "Hold" started'), 'You switched the output off']));
  await expect(call('output', { on: true })).rejects.toThrow(/person watching switched the output off/);
  expect(await call('output', { on: true, person_agreed: true })).toMatchObject({ output: 'on' });
}, 20_000);

const cell = (volts: number) => ({ kind: 'battery', emptyVolts: 3, fullVolts: 4.2, ohms: 0.1, capacityAh: 0.05, charge: (volts - 3) / 1.2 }) as SimulatedLoad;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

it('charges a battery only after the person approves, until it is full', async () => {
  const { supply, hub, call } = await rig(cell(4.197));
  const page = new Page(hub); const person = new Dps150(page); await person.connect(); undo.push(() => person.disconnect());
  const asked = await call('charge_battery', { chemistry: 'li-ion', cells: 1, capacity_ah: 0.05, amps: 0.05, wait_seconds: 1 });
  expect(asked).toMatchObject({ battery_charge: { state: expect.stringContaining('waiting for the person'), plan: { volts: 4.2, amps: 0.05 } }, monitor_url: hub.url });
  expect(supply.output).toBe(false); expect(page.proposal).toMatchObject({ settings: { chemistry: 'li-ion', cells: 1 }, fast: false });
  await expect(call('output', { on: true, source_connected_ok: true })).rejects.toThrow(/not answered the charge request/);
  page.answer(true); await wait(2500);
  expect(page.proposal).toBeNull(); expect((await call('status')).battery_charge.state).toContain('charging'); expect(supply.output).toBe(true);
  await expect(call('set', { volts: 5 })).rejects.toThrow(/battery is charging/);
  let state = ''; for (let i = 0; i < 30 && !/^(fin|fail|stop)/.test(state); i++) { await wait(1000); state = (await call('status')).battery_charge.state; }
  expect(state).toBe('finished: the battery is full'); expect(supply.output).toBe(false);
}, 45_000);

it('does not charge when refused, withdrawn, above the limits or too fast', async () => {
  const { supply, hub, call } = await rig(cell(3.7));
  const page = new Page(hub); const person = new Dps150(page); await person.connect(); undo.push(() => person.disconnect());
  const ask = (more: object = {}) => call('charge_battery', { chemistry: 'li-ion', cells: 1, capacity_ah: 0.05, wait_seconds: 5, ...more });
  await expect(ask({ cells: 2 })).rejects.toThrow(/limit the person set for agents/);
  await expect(ask({ amps: 0.3 })).rejects.toThrow(/too high/);
  const refused = ask(); await wait(1000); page.answer(false); expect((await refused).battery_charge.state).toBe('not started: The person refused.');
  const taken = ask(); await wait(1000); await call('output', { on: false }); expect((await taken).battery_charge.state).toContain('withdrew'); expect(page.proposal).toBeNull();
  const fast = ask({ amps: 0.1 }); await wait(1000); expect(page.proposal.fast).toBe(true);
  page.answer(true, false); await wait(500); expect(supply.output).toBe(false); // The extra warning was not accepted.
  page.answer(true, true); expect((await fast).battery_charge.state).toContain('charging'); await wait(1500); expect(supply.output).toBe(true);
  await person.setOutput(false); await wait(1500); expect((await call('status')).battery_charge.state).toMatch(/^(stopped|failed)/); expect(supply.output).toBe(false);
}, 30_000);

it('keeps other websites and strangers out', async () => {
  const { hub } = await rig(); const base = new URL(hub.url).origin;
  await expect(new Page(hub, hub.code, 'https://evil.example').open({ onData() {}, onLost() {} })).rejects.toThrow(/403/);
  await expect(new Page(hub, 'nope12').open({ onData() {}, onLost() {} })).rejects.toThrow('wrong');
  expect((await fetch(`${base}/tool/status`, { method: 'POST', body: '{}' })).status).toBe(403);
  expect((await fetch(`${base}/tool/status`, { method: 'POST', body: '{}', headers: { authorization: `Bearer ${hub.token}`, origin: base } })).status).toBe(403);
  if (!UI) return; // The page is only there after a build.
  expect((await fetch(`${base}/..%2f..%2fpackage.json`)).status).toBe(404);
  expect(await (await fetch(base)).text()).toContain('<html data-remote="agent"');
});

it('shares one supply between agents and the command line, and switches off when the agent leaves', async () => {
  const { supply, hub, call, options } = await rig();
  await call('set', { volts: 5, amps: 1 });
  const second = new HubClient(options); expect(await second.call('output', { on: true })).toMatchObject({ output: 'on' });
  await expect(second.call('set', { volts: 6 })).rejects.toThrow(/limit/);
  const cli = new Dps150(new HubTransport((await findHub(options))!)); await cli.connect(); expect(cli.state.snapshot!.output).toBe(true); await cli.disconnect();
  await second.close(); expect(supply.output).toBe(true); // It only borrowed the supply.
  await hub.close(); expect(supply.output).toBe(false); expect(await findHub(options)).toBeNull();
}, 15_000);

it('works for a real MCP client over standard input and output', async () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', 'packages/cli/src/main.ts', 'mcp', '--sim', '--max-volts', '9'], env: { ...process.env as Record<string, string>, HOME: folder(), USERPROFILE: '' } });
  const client = new Client({ name: 'test', version: '1' }); await client.connect(transport); undo.push(() => client.close());
  expect(client.getInstructions()).toContain('Start with status');
  expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['status', 'set', 'output', 'measure', 'run_program', 'protect', 'charge_battery', 'release']);
  const call = async (name: string, args: object = {}) => { const r = await client.callTool({ name, arguments: { ...args } }) as any; return r.isError ? r.content[0].text : JSON.parse(r.content[0].text); };
  expect(await call('set', { volts: 9, amps: 0.5 })).toMatchObject({ set: { volts: 9, amps: 0.5 } });
  expect(await call('set', { volts: 10 })).toContain('Only they can raise it');
  const iv = await call('run_program', { steps: [{ kind: 'set', voltage: 0, current: 1, seconds: 0 }, { kind: 'output', on: true }, { kind: 'sweep', quantity: 'voltage', from: 0, to: 2, step: 1, dwellSeconds: 0.5 }] });
  expect(iv).toMatchObject({ program: 'finished', output: 'off' }); expect(iv.measured.samples.rows.length).toBeGreaterThan(2);
}, 25_000);
