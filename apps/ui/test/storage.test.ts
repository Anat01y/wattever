import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { Recording, Reg, Cmd, readFloat } from '@wattever/core';
import { WebSerialTransport } from '../src/transports/web-serial';
const rec = () => { const r = new Recording(); for (const t of [0, 500]) r.add({ time: t, voltage: 1, current: 1, power: 1 }); return r; };
it('saving works again after the browser closed the database connection', async () => {
  vi.resetModules(); const real = indexedDB.open.bind(indexedDB); let db: any;
  indexedDB.open = ((...a: [string, number]) => { const q = real(...a); q.addEventListener('success', () => { db = q.result; }); return q; }) as any;
  const H = await import('../src/history');
  await H.saveRecording('a', rec()); db.close(); // what the browser does on forced close (then fires "close")
  db.onclose?.(new Event('close')); // fake-indexeddb cannot dispatch real events
  await H.saveRecording('b', rec()); expect(await H.listRecordings()).toHaveLength(2);
});
it('saving works again after one failed open', async () => {
  vi.resetModules(); const real = indexedDB.open; let n = 1;
  indexedDB.open = function (...a: any) { if (n-- > 0) { const q: any = {}; setTimeout(() => { q.error = new Error('transient'); q.onerror(); }); return q; } return (real as any).apply(indexedDB, a); } as any;
  const H = await import('../src/history');
  await H.saveRecording('a', rec()).catch(() => {}); await H.saveRecording('b', rec());
});
it('web serial port can be reopened after a non-fatal read error', async () => {
  // Spec: open() rejects with InvalidStateError unless closed; BufferOverrunError/BreakError leave the port open.
  let state = 'closed'; let ctl: any;
  const port: any = { readable: null, writable: null,
    async open() { if (state !== 'closed') throw new DOMException('The port is already open.', 'InvalidStateError'); state = 'opened'; this.readable = new ReadableStream({ start(c) { ctl = c; } }); this.writable = new WritableStream(); },
    async close() { state = 'closed'; } };
  const { Dps150 } = await import('@wattever/core');
  const handlers = { onData() {}, onLost: vi.fn() }; void Dps150;
  await new WebSerialTransport(port).open(handlers); ctl.error(new DOMException('x', 'BufferOverrunError')); await new Promise((r) => setTimeout(r, 20));
  expect(handlers.onLost).toHaveBeenCalled(); await new WebSerialTransport(port).open(handlers);
});
it('CLI set lowers voltage before raising current', async () => {
  const seen: string[] = []; let sim: any;
  vi.resetModules(); vi.doMock('../../../packages/cli/src/node-serial', () => ({ findPorts: async () => { throw new Error('no'); } }));
  vi.doMock('@wattever/core', async (o) => { const m = await o<any>(); return { ...m, SimulatedSupply: class extends m.SimulatedSupply { constructor() { super({ kind: 'resistor', ohms: 2 }); sim = this; (this as any).floats.set(Reg.VoltageSet, 12); (this as any).floats.set(Reg.CurrentSet, 0.1); (this as any).output = true; }
    async write(b: any) { await super.write(b); const f = this.received.at(-1); if (f?.cmd === Cmd.Write) seen.push(`${(this as any).floatOf(Reg.VoltageSet).toFixed(1)}V/${(this as any).floatOf(Reg.CurrentSet).toFixed(1)}A load ${this.measured.current.toFixed(1)}A`); } } }; });
  const argv = process.argv; process.argv = ['node', 'x', 'set', '-v', '3.3', '-i', '5', '--sim'];
  await import('../../../packages/cli/src/main'); await new Promise((r) => setTimeout(r, 1500)); process.argv = argv; void sim; void readFloat;
  expect(seen[0]).toMatch(/^3.3V/);
});
it('recovers an unfinished recording after a crash', async () => {
  vi.resetModules(); const H = await import('../src/history');
  const before = (await H.listRecordings()).length;
  const r = new Recording(); const start = Date.now() - 3_600_000; const draft = new H.Draft();
  for (let i = 0; i < 50; i++) { r.add({ time: start + i * 500, voltage: i, current: 1, power: i }); if (i % 20 === 19) await draft.save(r); }
  expect(await H.recoverDrafts()).toBe(1);
  const list = await H.listRecordings(); expect(list).toHaveLength(before + 1);
  expect(list.find((x) => x.name.startsWith('Recovered'))!.samples).toBe(40);
  expect(await H.recoverDrafts()).toBe(0);
});
