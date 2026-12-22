import { useSyncExternalStore } from 'react';
import {
  CHEMISTRIES, Dps150, Recording, SimulatedSupply, TripLatchedError, runCharge, runProgram,
  type ChargePlan, type ChargeSettings, type DeviceState, type Program, type SimulatedLoad, type Transport,
} from '@wattever/core';
import { isTauri } from '@tauri-apps/api/core';
import { chime } from './alerts';
import { Draft, recoverDrafts, saveRecording } from './history';
import { N, languageReady, t, translateMessage } from './i18n';
import { getGuard, keepPanel, saveKeepPanel } from './preferences';
import { isAndroidApp, isDesktopApp } from './platform';
import { startSharing, type Sharing } from './sharing';
import { STARTER, loadPrograms } from './programs';
import { AndroidSerialTransport } from './transports/android-serial';
import { RemoteTransport, isRemote, type AgentAction, type Proposal } from './transports/remote';
import { TauriSerialTransport } from './transports/tauri-serial';
import { WebSerialTransport } from './transports/web-serial';
import { WebUsbTransport } from './transports/web-usb';

const IDLE: DeviceState = { status: 'disconnected', info: null, snapshot: null, panelMode: false, lostReason: null };

export type Job =
  | { kind: 'program'; program: Program; step: number; cycle: number; elapsedSeconds: number }
  | { kind: 'charge'; plan: ChargePlan; settings: ChargeSettings; startedAt: number; startAh: number; phase: 'checking' | 'charging' | 'topping up' };

export interface AppState {
  device: DeviceState;
  simulated: boolean;
  /** Raised for every new sample so graphs redraw. */
  tick: number;
  recordingSince: number | null;
  /** Bumped when saved recordings change. */
  historyVersion: number;
  error: string | null;
  notice: string | null;
  job: Job | null;
  sharing: Sharing | null;
  /** What an AI agent did, newest first. */
  actions: AgentAction[];
  proposal: Proposal | null;
  /** Edits live here and not in the panels, so changing tabs never loses them. */
  program: Program;
  battery: ChargeSettings;
  /** Recordings that could not be saved yet. */
  unsaved: number;
  dialog: null | { kind: 'trip'; protection: string } | { kind: 'disconnect'; quit?: boolean };
}

let state: AppState = {
  device: IDLE, simulated: false, tick: 0, recordingSince: null, historyVersion: 0, error: null, notice: null, job: null, sharing: null, actions: [], proposal: null, dialog: null,
  program: loadPrograms()[0] ?? STARTER, battery: { chemistry: 'li-ion', cells: 1, capacityAh: 2, chargeAmps: 1 }, unsaved: 0,
};
const listeners = new Set<() => void>();
const set = (change: Partial<AppState>) => {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useApp = () => useSyncExternalStore(subscribe, () => state);
export const getApp = () => state;
export const editProgram = (program: Program) => set({ program });
export const editBattery = (battery: ChargeSettings) => set({ battery });

// The example program is made before the language file arrives.
void languageReady.then(() => { if (state.program === STARTER) set({ program: { ...STARTER, name: t('Voltage sweep') } }); });

/** About 14 hours of live data at two samples a second. */
export let live = new Recording(100_000);
let recording: Recording | null = null;
let endedByUser = false;
let recordingName: string | null = null;
let draft: Draft | null = null;
let device: Dps150 | null = null;
let simulator: SimulatedSupply | null = null;

export const usbSupport: 'native' | 'serial' | 'usb' | null = isTauri() ? 'native' :
  'serial' in navigator && !/Android/i.test(navigator.userAgent) ? 'serial' : 'usb' in navigator ? 'usb' : null;

const message = (error: unknown) => translateMessage(error instanceof Error ? error.message : String(error));

/** Runs a device action and shows any failure to the user. */
export async function run(action: (device: Dps150) => Promise<unknown>): Promise<boolean> {
  if (!device) return false;
  if (state.job) {
    set({ error: t('Stop the running program or charge before changing settings.') });
    return false;
  }
  try {
    await action(device);
    if (state.error) set({ error: null });
    return true;
  } catch (error) {
    if (error instanceof TripLatchedError) set({ dialog: { kind: 'trip', protection: error.protection } });
    else set({ error: message(error) });
    return false;
  }
}

async function connect(transport: Transport, simulated: boolean): Promise<void> {
  const next = new Dps150(transport);
  next.guard = getGuard();
  device = next;
  // A pulled cable must not cost the graph that led up to it.
  if (simulated || state.simulated || endedByUser) live = new Recording(100_000);
  endedByUser = false;
  set({ simulated, error: null, tick: 0 });
  next.onState((deviceState) => {
    if (device !== next) return;
    const before = state.device;
    set({ device: deviceState });
    const tripped = (s: DeviceState) => s.status === 'connected' && s.snapshot !== null && s.snapshot.protection !== 'none';
    if (tripped(deviceState) && !tripped(before)) chime('alarm');
    if (deviceState.lostReason && !before.lostReason) chime('alarm');
    if (deviceState.status === 'disconnected') {
      if (state.proposal) set({ proposal: null });
      if (recording) void stopRecording();
      if (endShare) void stopShare();
    }
  });
  next.onSample((sample) => {
    live.add(sample);
    if (recording) {
      recording.add(sample);
      if (recording.length % 20 === 0) void draft?.save(recording);
    }
    set({ tick: state.tick + 1 });
  });
  try {
    await next.connect();
    // A phone remote shares the computer's session, so the computer decides.
    if (keepPanel() && !isRemote) await next.setPanelMode(true);
  } catch (error) {
    set({ error: message(error) });
  }
}

async function chooseUsb(): Promise<Transport> {
  if (usbSupport === 'serial') return (await WebSerialTransport.known()) ?? WebSerialTransport.choose();
  if (usbSupport === 'usb') return WebUsbTransport.choose();
  const Native = isAndroidApp ? AndroidSerialTransport : TauriSerialTransport;
  const ports = await Native.ports();
  if (!ports.length) throw new Error('No supply found. Check that a data cable is in the micro-USB port.');
  if (ports.length > 1) throw new Error('More than one supply is connected. Unplug the others and try again.');
  return new Native(ports[0]!);
}

export async function connectUsb(): Promise<void> {
  try {
    await connect(await chooseUsb(), false);
  } catch (error) {
    // The user closing the browser's device picker is not an error.
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) set({ error: message(error) });
  }
}

let remote: RemoteTransport | null = null;
export function answerCharge(allow: boolean, fast = false): void {
  if (state.proposal) remote?.answerCharge(state.proposal.id, allow, fast);
  set({ proposal: null });
}

export async function connectRemote(code: string): Promise<void> {
  set({ actions: [], proposal: null });
  remote = new RemoteTransport(code.trim(), (message) => {
    if (!('proposal' in message)) return set({ actions: [message, ...state.actions].slice(0, 50) });
    if (message.proposal) chime('alarm');
    set({ proposal: message.proposal });
  });
  await connect(remote, false);
}

let endShare: (() => Promise<void>) | null = null;
export async function startShare(): Promise<void> {
  try {
    endShare = await startSharing(() => device, { isBusy: () => state.job !== null, stopJob: cancelJob }, (sharing) => set({ sharing }));
  } catch (error) {
    set({ error: message(error) });
  }
}
export async function stopShare(): Promise<void> {
  await endShare?.();
  endShare = null;
  set({ sharing: null });
}

export async function connectSimulator(): Promise<void> {
  simulator = new SimulatedSupply({ kind: 'resistor', ohms: 10 });
  await connect(simulator, true);
}

export function setSimulatedLoad(load: SimulatedLoad): void {
  if (simulator) simulator.load = load;
}

export function requestDisconnect(): void {
  // A phone leaving does not end the desktop's session, so there is nothing to ask.
  if (state.device.snapshot?.output && !isRemote) set({ dialog: { kind: 'disconnect' } });
  else void disconnect(false);
}

export async function disconnect(outputOff: boolean): Promise<void> {
  const quit = state.dialog?.kind === 'disconnect' && state.dialog.quit;
  set({ dialog: null });
  if (state.job) {
    cancelJob();
    await jobDone;
  }
  const ok = await run((d) => d.disconnect({ outputOff }));
  if (ok) endedByUser = true;
  if (quit && ok) await quitApp();
}

async function quitApp(): Promise<void> {
  await stopRecording();
  if (state.unsaved) return; // Shown with a retry. Closing again quits anyway.
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().destroy();
}

if (isDesktopApp) {
  void import('@tauri-apps/api/window').then(({ getCurrentWindow }) =>
    getCurrentWindow().onCloseRequested(async (event) => {
      if (state.device.status !== 'connected') return;
      event.preventDefault();
      const outputOn = () => state.device.snapshot?.output === true;
      if (!outputOn() && state.job) {
        cancelJob();
        await jobDone;
      }
      if (outputOn()) set({ dialog: { kind: 'disconnect', quit: true } });
      // Closing the session unlocks the front panel. If that fails, stay open and say so.
      else if (state.device.status !== 'connected' || await run((d) => d.disconnect())) await quitApp();
    }));
}

/** Pressing the switch during a job stops the job, which turns the output off. */
export const toggleOutput = () => {
  if (state.job) return Promise.resolve(cancelJob());
  return run((d) => d.setOutput(!d.state.snapshot?.output));
};
export const dismissNotice = () => set({ notice: null });

let abort: AbortController | null = null;
let jobDone: Promise<void> = Promise.resolve();
export const cancelJob = () => abort?.abort();

/** A sleeping screen can suspend the page, and with it the checks that end the job. */
let awake: Promise<WakeLockSentinel | null | undefined> | null = null;
const stayAwake = () => { awake = navigator.wakeLock?.request('screen').catch(() => null) ?? null; };
document.addEventListener('visibilitychange', () => {
  // The browser drops the lock whenever the page is hidden.
  if (state.job && document.visibilityState === 'visible') stayAwake();
});

function startJob(name: string, first: Job, work: (device: Dps150, signal: AbortSignal) => Promise<string>): Promise<void> {
  const target = device;
  if (!target || state.job) return Promise.resolve();
  const controller = new AbortController();
  abort = controller;
  set({ job: first, error: null, notice: null });
  // A recording the user started carries on afterwards.
  const mine = !recording;
  if (mine) startRecording(name);
  const started = mine ? recording : null;
  stayAwake();
  const panelMode = target.state.panelMode; // Jobs need the fast readings.
  jobDone = (panelMode ? target.setPanelMode(false) : Promise.resolve())
    .then(() => work(target, controller.signal))
    .then((notice): Partial<AppState> => ({ notice }), (error: unknown): Partial<AppState> => ({ error: message(error) }))
    .then(async (result) => {
      if (started && recording === started) await stopRecording();
      if (panelMode && target.state.status === 'connected') {
        await target.setPanelMode(true).catch((error: unknown) => { result.error ??= message(error); });
      }
      void awake?.then((lock) => lock?.release());
      // Last, so the next job cannot start while this one is still putting things back.
      set({ job: null, ...result });
      chime(result.error ? 'alarm' : 'done');
    });
  return jobDone;
}

export const startProgram = (program: Program) =>
  startJob(program.name, { kind: 'program', program, step: 0, cycle: 0, elapsedSeconds: 0 }, async (target, signal) => {
    const outcome = await runProgram(target, program, signal, { onProgress: (p) => set({ job: { kind: 'program', program, ...p } }) });
    if (outcome.reason === 'stopped') return t('{name} stopped: {detail}. The output is off.', { name: program.name, detail: translateMessage(outcome.detail) });
    return outcome.reason === 'finished' ? t('{name} finished. The output is off.', { name: program.name }) : t('{name} cancelled. The output is off.', { name: program.name });
  });

export const startCharge = (plan: ChargePlan, settings: ChargeSettings) => {
  if (state.simulated && simulator) {
    const { cellVolts, minCellVolts } = CHEMISTRIES[settings.chemistry];
    simulator.load = {
      kind: 'battery', emptyVolts: settings.cells * (minCellVolts + 0.5 * (cellVolts - minCellVolts)), fullVolts: plan.voltage,
      ohms: 0.1 * settings.cells, capacityAh: settings.capacityAh, charge: 0.5,
    };
  }
  const job = { kind: 'charge', plan, settings, startedAt: Date.now(), startAh: state.device.snapshot?.ampHours ?? 0 } as const;
  const name = `${CHEMISTRIES[settings.chemistry].label.replace(/ \(.*/, '')} ${settings.cells}S, ${t('charging')}`;
  return startJob(name, { ...job, phase: 'checking' }, async (target, signal) => {
    const outcome = await runCharge(target, plan, signal, { onPhase: (phase) => set({ job: { ...job, phase } }) });
    if (outcome.reason === 'limit') return t('Charging stopped: {detail}. The output is off.', { detail: translateMessage(outcome.detail) });
    return outcome.reason === 'full' ? t('The battery is full. The output is off.') : t('Charging stopped. The output is off.');
  });
};
/** Applies new safe limits to the connected supply at once. */
export const applyGuard = () => { if (device) device.guard = getGuard(); };
/** Remembers whether the supply's own buttons should keep working, and applies it at once when connected. */
export async function setKeepPanel(on: boolean): Promise<void> {
  if (device?.state.status === 'connected' && !await run((d) => d.setPanelMode(on))) return;
  saveKeepPanel(on);
}
export const turnOff = () => (state.job ? Promise.resolve(cancelJob()) : run((d) => d.setOutput(false)));
/** Puts the message away. The next lost connection shows it again. */
export const dismissLost = () => set({ device: { ...state.device, lostReason: null } });
export const dismissError = () => set({ error: null });
export const closeDialog = () => set({ dialog: null });
export const showError = (error: unknown) => set({ error: message(error) });

export function startRecording(name: string | null = null): void {
  recording = new Recording();
  recordingName = name;
  draft = new Draft();
  set({ recordingSince: Date.now() });
}

const SAVED = N('Recording saved. Open it under Recordings.');
type Finished = { recording: Recording; name: string; draft: Draft | null };
let unsaved: Finished[] = [];

/** Stops and saves. Anything that cannot be saved is kept, and tried again on the next call. */
export async function stopRecording(): Promise<void> {
  if (recording) {
    const finished = { recording, draft, name: `${state.simulated ? `${t('Simulated')}: ` : ''}${recordingName ?? t('Recording')} ${new Date(recording.time[0] ?? Date.now()).toLocaleString()}` };
    if (recording.length > 1) unsaved.push(finished);
    else void draft?.discard().catch(() => undefined);
    recording = draft = null;
    set({ recordingSince: null });
  }
  const waiting = unsaved;
  unsaved = [];
  for (const item of waiting) {
    try {
      await saveRecording(item.name, item.recording);
      await item.draft?.discard().catch(() => undefined);
      set({ historyVersion: state.historyVersion + 1, notice: state.notice ?? t(SAVED) });
      const shown = t(SAVED);
      // Good news should not cover the figures for long. How a job ended stays until dismissed.
      setTimeout(() => { if (state.notice === shown) set({ notice: null }); }, 6000);
    } catch (error) {
      unsaved.push(item);
      set({ error: t('The recording could not be saved: {detail}. It is kept while the app is open.', { detail: message(error) }) });
    }
  }
  set({ unsaved: unsaved.length });
}

export const getUnsaved = (): readonly Finished[] => unsaved;

export function clearGraph(): void {
  live = new Recording(100_000);
  set({ tick: state.tick + 1 });
}

window.addEventListener('beforeunload', (event) => {
  if (!isTauri() && !isRemote && state.device.status === 'connected' && !state.simulated && (state.device.snapshot?.output || recording)) {
    event.preventDefault();
  }
});

if (!isRemote) {
  void recoverDrafts().then((count) => {
    if (count) set({ historyVersion: state.historyVersion + 1, notice: t('An unfinished recording was recovered. Open it under Recordings.') });
  }).catch(() => undefined);
}
