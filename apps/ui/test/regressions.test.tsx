// @vitest-environment happy-dom
// Bugs found in review, each reproduced before it was fixed.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Cmd, Reg, SimulatedSupply, planCharge } from '@wattever/core';
const h = vi.hoisted(() => ({ tauri: false, saves: [] as any[], saveDelay: 0, saveFail: false, close: null as any, destroyed: 0, sims: [] as any[], calls: [] as any[] }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => h.tauri, invoke: async (c: string, a: any) => { h.calls.push([c, a]); }, Channel: class {} }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ onCloseRequested: async (f: any) => { h.close = f; }, destroy: async () => { h.destroyed++; } }) }));
vi.mock('../src/history', () => ({ saveRecording: async (_n: string, r: any) => { await new Promise((x) => setTimeout(x, h.saveDelay)); if (h.saveFail) throw new Error('quota'); h.saves.push(r); }, listRecordings: async () => [],
  recoverDrafts: async () => 0, Draft: class { save() {} async discard() {} } }));
vi.mock('../src/Graph', () => ({ Graph: () => null }));
vi.mock('@wattever/core', async (o) => { const m = await o<any>(); return { ...m, SimulatedSupply: class extends m.SimulatedSupply { constructor(...a: any[]) { super(...a); h.sims.push(this); } } }; });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let S: typeof import('../src/store'); let unmount = () => {}; let ui: HTMLElement;
async function start(render = false) {
  vi.resetModules(); h.sims.length = 0; h.saves.length = 0; h.saveDelay = 0; h.saveFail = false; h.destroyed = 0; localStorage.clear(); document.body.innerHTML = '';
  S = await import('../src/store');
  if (render) {
    const { App } = await import('../src/App'); const { createRoot } = await import('react-dom/client'); const R = await import('react');
    ui = document.body.appendChild(document.createElement('div')); const root = createRoot(ui);
    await R.act(async () => root.render(R.createElement(App))); unmount = () => root.unmount();
    act2 = R.act as any;
  }
  await (render ? act2!(() => S.connectSimulator()) : S.connectSimulator());
}
let act2: undefined | ((f: () => any) => Promise<any>);
afterEach(async () => { h.tauri = false; const stop = async () => { S.cancelJob(); await S.disconnect(true); await wait(20); unmount(); }; await (act2 ? act2(stop) : stop()); unmount = () => {}; });
const click = (t: string) => act2!(async () => { const b = [...ui.querySelectorAll('button')].find((x) => x.textContent!.trim().startsWith(t))!; if (!b) throw new Error('no ' + t); b.click(); await wait(20); });
const type = (el: HTMLInputElement, v: string) => act2!(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); });
const sup = () => h.sims.at(-1) as SimulatedSupply;
const hold = { name: 'p', repeat: 1, stop: {}, steps: [{ kind: 'output', on: true }, { kind: 'set', voltage: 5, current: 1, seconds: 60 }] } as any;

it('unsaved program survives a tab change while running', async () => {
  await start(true); await click('Automate');
  const v = () => [...ui.querySelectorAll('.automate ol input')].map((i: any) => i.value).join();
  await type(ui.querySelectorAll<HTMLInputElement>('.automate ol input')[2]!, '30');
  const before = v(); await click('Run program'); await click('Control'); await click('Automate');
  expect([v(), !!ui.querySelector('[aria-current=step]')]).toEqual([before, true]);
}, 15000);

it('battery panel shows the running plan after a tab change', async () => {
  await start(true); await click('Battery');
  await act2!(async () => { const s = ui.querySelector('select')!; s.value = 'lifepo4'; s.dispatchEvent(new Event('change', { bubbles: true })); });
  await act2!(async () => { ui.querySelector<HTMLInputElement>('.battery input[type=checkbox]')!.click(); });
  const v = () => ui.querySelector('.battery dl')!.textContent; const before = v();
  await click('Charge a simulated'); await click('Control'); await click('Battery');
  expect(ui.textContent).toContain('Stop charging'); expect(v()).toBe(before);
}, 15000);

it('banner does not claim output off when the link drops right after switch-on', async () => {
  await start(true);
  await act2!(async () => { const p = S.toggleOutput(); while (!sup().output) await wait(2); sup().unplug(); await p; });
  expect(sup().output).toBe(true); expect(ui.querySelector('.danger')!.textContent).not.toContain('The output was off');
}, 15000);

it('typing during a pending Set is kept', async () => {
  await start(true); const f = () => document.getElementById('set-voltage') as HTMLInputElement;
  await type(f(), '5'); await act2!(async () => { f().form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await wait(20); });
  await type(f(), '1'); await act2!(() => wait(600)); expect(f().value).toBe('1');
}, 15000);

it('manual recording continues after a job', async () => {
  await start(); S.startRecording();
  await S.startProgram({ ...hold, steps: [{ kind: 'set', voltage: 5, current: 1, seconds: 1 }] });
  expect(S.getApp().recordingSince).not.toBeNull();
}, 15000);

it('failed save keeps the data', async () => {
  await start(); S.startRecording(); await wait(1300); h.saveFail = true; await S.stopRecording(); h.saveFail = false; await S.stopRecording();
  expect([S.getApp().error, h.saves.length]).toEqual([expect.any(String), 1]);
}, 15000);

it('panel mode stays off during a second job', async () => {
  await start(); await S.run((d) => d.setPanelMode(true)); h.saveDelay = 300;
  const first = S.startProgram({ ...hold, steps: [{ kind: 'set', voltage: 5, current: 1, seconds: 1 }] });
  while (S.getApp().job) await wait(5); void S.startProgram(hold); await first; await wait(700);
  expect([S.getApp().job !== null, S.getApp().device.panelMode]).toEqual([true, false]);
}, 15000);

it('quit during a job never leaves output on', async () => {
  h.tauri = true; await start(); await wait(50);
  void S.startProgram({ ...hold, steps: [{ kind: 'set', voltage: 5, current: 1, seconds: 1 }, ...hold.steps] });
  let stop = false; h.destroyed = 0; await wait(400);
  await h.close({ preventDefault() {} }); void stop;
  const r = { destroyed: h.destroyed, jobStillRunning: S.getApp().job !== null, sessionClosed: sup().received.filter((f) => f.cmd === Cmd.Session).at(-1)!.data[0] === 0 };
  expect(r).toEqual({ destroyed: 1, jobStillRunning: false, sessionClosed: true });
}, 15000);
it('quit just as a program switches on', async () => {
  h.tauri = true; await start(); await wait(50); h.destroyed = 0;
  void S.startProgram(hold); while (!sup().output) await wait(1);
  await h.close({ preventDefault() {} });
  expect({ destroyed: h.destroyed, outputAtExit: sup().output, asked: S.getApp().dialog }).not.toEqual({ destroyed: 1, outputAtExit: true, asked: null });
}, 15000);

it('wake lock is re-acquired when the page returns', async () => {
  let n = 0; Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => { n++; return { release: async () => {} }; } } });
  await start(); void S.startProgram(hold); await wait(100);
  for (const s of ['hidden', 'visible']) { Object.defineProperty(document, 'visibilityState', { configurable: true, value: s }); document.dispatchEvent(new Event('visibilitychange')); }
  await wait(50); expect(n).toBe(2);
}, 15000);
void Reg; void planCharge; void beforeEach;

it('the native save dialog gets a file name every system accepts', async () => {
  h.tauri = true; await start(); h.calls.length = 0;
  const { download } = await import('../src/HistoryPanel'); download('Запись 12/22/2026, 10:43:41 AM.csv', 'x', 'text/csv');
  expect(h.calls.find(([c]) => c === 'save_text')[1].name).toBe('Запись-12-22-2026-10-43-41-AM.csv');
});

it('changing tabs works where scrollTo returns a promise', async () => {
  const old = window.scrollTo; window.scrollTo = (async () => undefined) as any;
  try { await start(true); await click('Automate'); await click('Safety'); expect(ui.querySelector('main')!.textContent).toContain('Before you connect a battery'); } finally { window.scrollTo = old; }
}, 15000);

it('a crashed interface still offers a working off button', async () => {
  await start(true); await act2!(async () => { await S.toggleOutput(); }); expect(sup().output).toBe(true);
  const { CrashGuard } = await import('../src/Crash'); const { createRoot } = await import('react-dom/client'); const R = await import('react');
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {}); const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box); const Broken = () => { throw new Error('boom'); };
  await act2!(async () => root.render(R.createElement(CrashGuard, null, R.createElement(Broken)))); quiet.mockRestore();
  await act2!(async () => { box.querySelector('button')!.click(); await wait(600); });
  expect([sup().output, box.textContent!.includes('The output is off.')]).toEqual([false, true]); await act2!(async () => root.unmount());
}, 15000);

it('a chosen theme wins over the system theme in the built stylesheet', async () => {
  // The build turns light-dark() into variables, which only rules in the stylesheet can switch.
  const { build } = await import('vite');
  const out = await build({ configFile: false, logLevel: 'silent', build: { write: false, rollupOptions: { input: `${process.cwd()}/apps/ui/src/styles.css` } } }) as any;
  const css: string = out.output.find((f: any) => f.fileName.endsWith('.css')).source.toString();
  expect(css).toMatch(/\[data-theme="?dark"?\]\{[^}]*--lightningcss-dark:initial/); expect(css).toMatch(/\[data-theme="?light"?\]\{[^}]*--lightningcss-light:initial/);
  const { setTheme } = await import('../src/theme'); setTheme('dark'); expect(document.documentElement.dataset.theme).toBe('dark');
}, 15000);

it('the theme can be chosen before connecting, and Settings shows the same choice', async () => {
  await start(true); await act2!(() => S.disconnect(true));
  const pressed = () => ui.querySelector('.theme [aria-pressed=true]')!.textContent;
  await click('Dark'); expect([pressed(), document.documentElement.dataset.theme]).toEqual(['Dark', 'dark']);
  await click('Settings'); expect(pressed()).toBe('Dark'); await click('System'); expect(document.documentElement.dataset.theme).toBe('system');
}, 15000);

const esc = (target: EventTarget) => act2!(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await wait(400); });
it('Esc turns the output off from every screen, but first cancels an unsent edit', async () => {
  await start(true);
  const on = () => act2!(async () => { await S.toggleOutput(); });
  await on(); await click('Settings'); await esc(document.body); expect(sup().output).toBe(false);
  await click('Control'); await on();
  const field = document.getElementById('set-voltage') as HTMLInputElement;
  await type(field, '7'); await esc(field); expect(sup().output).toBe(true);
  expect(field.value).not.toBe('7');
  await esc(field); expect(sup().output).toBe(false);
  await esc(document.body); expect(sup().output).toBe(false); // It never turns anything on.
}, 15000);

it('Esc stops a running program', async () => {
  await start(true); await act2!(async () => { void S.startProgram(hold); while (!sup().output) await wait(5); });
  await esc(document.body); await act2!(() => wait(600));
  expect([S.getApp().job, sup().output]).toEqual([null, false]);
}, 15000);

it('O works on a keyboard with another alphabet', async () => {
  await start(true);
  await act2!(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'щ', code: 'KeyO', bubbles: true })); await wait(400); });
  expect(sup().output).toBe(true);
}, 15000);

it('the front panel setting is remembered and used on the next connection', async () => {
  await start(true); expect(S.getApp().device.panelMode).toBe(false);
  await act2!(async () => { await S.setKeepPanel(true); }); expect(S.getApp().device.panelMode).toBe(true);
  await act2!(async () => { await S.disconnect(true); await S.connectSimulator(); });
  expect([S.getApp().device.panelMode, localStorage.getItem('wattever.keepPanel')]).toEqual([true, 'true']);
}, 15000);

it('every message can be put away, and battery warnings return next time', async () => {
  await start(true); await click('Battery');
  const warnings = () => ui.querySelectorAll('.warning').length;
  expect(warnings()).toBe(2); await click('Hide'); await click('Hide'); expect(warnings()).toBe(0);
  await click('Control'); await click('Battery'); expect(warnings()).toBe(0);
  await act2!(async () => { sup().unplug(); await wait(50); });
  expect(ui.querySelector('.banner.danger')).not.toBeNull(); await click('Hide'); expect(ui.querySelector('.banner.danger')).toBeNull();
  await click('Control'); expect(ui.textContent).toContain('front panel is locked'); await click('Hide'); expect(ui.textContent).not.toContain('front panel is locked');
  expect([localStorage.getItem('wattever.hidden.panel'), localStorage.getItem('wattever.hidden.batteryDamage')]).toEqual(['true', null]);
  await act2!(async () => { await S.connectSimulator(); sup().unplug(); await wait(50); });
  expect(ui.querySelector('.banner.danger')).not.toBeNull();
}, 15000);

it('charging above 1C needs the warning accepted, again after every change', async () => {
  await start(true); await click('Battery');
  const amps = () => ui.querySelectorAll<HTMLInputElement>('.battery .num input')[2]!;
  const boxes = () => [...ui.querySelectorAll<HTMLInputElement>('.battery input[type=checkbox]')];
  const button = () => [...ui.querySelectorAll('button')].find((b) => b.textContent!.startsWith('Charge a simulated'))!;
  const tick = (i: number) => act2!(async () => { boxes()[i]!.click(); });
  await type(amps(), '4'); expect([boxes().length, ui.textContent!.includes('Charging at 2C')]).toEqual([2, true]);
  await tick(1); expect(button().disabled).toBe(true); // The usual confirmation alone is not enough.
  await tick(0); await tick(1); expect(button().disabled).toBe(false);
  await type(amps(), '4.5'); expect([boxes()[0]!.checked, button().disabled]).toEqual([false, true]);
  await type(amps(), '2'); expect(boxes().length).toBe(1);
  await type(amps(), '4'); await tick(0); await tick(1); await click('Charge a simulated'); await act2!(() => wait(4500));
  expect([sup().output, S.getApp().device.snapshot!.currentSet]).toEqual([true, 4]);
}, 15000);
