import { useSyncExternalStore } from 'react';
import {
  CHEMISTRIES, Dps150, Recording, SimulatedSupply, TripLatchedError, runCharge, runProgram,
  type ChargePlan, type ChargeSettings, type DeviceState, type Program, type SimulatedLoad, type Transport,
} from '@wattever/core';
import { isTauri } from '@tauri-apps/api/core';
import { saveRecording } from './history';
import { isAndroidApp, isDesktopApp } from './platform';
import { startSharing, type Sharing } from './sharing';
import { AndroidSerialTransport } from './transports/android-serial';
import { RemoteTransport, isRemote } from './transports/remote';
import { TauriSerialTransport } from './transports/tauri-serial';
import { WebSerialTransport } from './transports/web-serial';
import { WebUsbTransport } from './transports/web-usb';

const IDLE: DeviceState = { status: 'disconnected', info: null, snapshot: null, panelMode: false, lostReason: null };

export type Job =
  | { kind: 'program'; step: number; cycle: number; elapsedSeconds: number }
  | { kind: 'charge'; phase: 'checking' | 'charging' | 'topping up' };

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
  dialog: null | { kind: 'trip'; protection: string } | { kind: 'disconnect'; quit?: boolean };
}

let state: AppState = {
  device: IDLE, simulated: false, tick: 0, recordingSince: null, historyVersion: 0, error: null, notice: null, job: null, sharing: null, dialog: null,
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

/** About 14 hours of live data at two samples a second. */
export let live = new Recording(100_000);
let recording: Recording | null = null;
let device: Dps150 | null = null;
let simulator: SimulatedSupply | null = null;

export const usbSupport: 'native' | 'serial' | 'usb' | null = isTauri() ? 'native' :
  'serial' in navigator && !/Android/i.test(navigator.userAgent) ? 'serial' : 'usb' in navigator ? 'usb' : null;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Runs a device action and shows any failure to the user. */
export async function run(action: (device: Dps150) => Promise<unknown>): Promise<boolean> {
  if (!device) return false;
  if (state.job) {
    set({ error: 'Stop the running program or charge before changing settings.' });
    return false;
  }
  try {
    await action(device);
    return true;
  } catch (error) {
    if (error instanceof TripLatchedError) set({ dialog: { kind: 'trip', protection: error.protection } });
    else set({ error: message(error) });
    return false;
  }
}

async function connect(transport: Transport, simulated: boolean): Promise<void> {
  const next = new Dps150(transport);
  device = next;
  live = new Recording(100_000);
  set({ simulated, error: null, tick: 0 });
  next.onState((deviceState) => {
    if (device !== next) return;
    set({ device: deviceState });
    if (deviceState.status === 'disconnected') {
      if (recording) void stopRecording();
      if (endShare) void stopShare();
    }
  });
  next.onSample((sample) => {
    live.add(sample);
    recording?.add(sample);
    set({ tick: state.tick + 1 });
  });
  try {
    await next.connect();
  } catch (error) {
    set({ error: message(error) });
  }
}

async function chooseUsb(): Promise<Transport> {
  if (usbSupport === 'serial') return WebSerialTransport.choose();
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

export async function connectRemote(code: string): Promise<void> {
  await connect(new RemoteTransport(code.trim()), false);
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
  if (quit && ok) await quitApp();
}

async function quitApp(): Promise<void> {
  await stopRecording();
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().destroy();
}

if (isDesktopApp) {
  void import('@tauri-apps/api/window').then(({ getCurrentWindow }) =>
    getCurrentWindow().onCloseRequested(async (event) => {
      if (state.device.status !== 'connected') return;
      event.preventDefault();
      if (state.device.snapshot?.output) set({ dialog: { kind: 'disconnect', quit: true } });
      else {
        await run((d) => d.disconnect()); // Closing the session unlocks the front panel.
        await quitApp();
      }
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

function startJob(first: Job, work: (device: Dps150, signal: AbortSignal) => Promise<string>): Promise<void> {
  const target = device;
  if (!target || state.job) return Promise.resolve();
  const controller = new AbortController();
  abort = controller;
  set({ job: first, error: null, notice: null });
  if (!recording) startRecording();
  // A sleeping screen can suspend the page, and with it the checks that end the job.
  const awake = navigator.wakeLock?.request('screen').catch(() => null);
  const panelMode = target.state.panelMode; // Jobs need the fast readings.
  jobDone = (panelMode ? target.setPanelMode(false) : Promise.resolve())
    .then(() => work(target, controller.signal))
    .then((notice) => set({ job: null, notice }), (error: unknown) => set({ job: null, error: message(error) }))
    .then(stopRecording)
    .then(() => (panelMode && target.state.status === 'connected' ? target.setPanelMode(true) : undefined))
    .catch((error: unknown) => set({ error: message(error) }))
    .finally(() => void awake?.then((lock) => lock?.release()));
  return jobDone;
}

export const startProgram = (program: Program) =>
  startJob({ kind: 'program', step: 0, cycle: 0, elapsedSeconds: 0 }, async (target, signal) => {
    const outcome = await runProgram(target, program, signal, { onProgress: (p) => set({ job: { kind: 'program', ...p } }) });
    if (outcome.reason === 'stopped') return `${program.name} stopped: ${outcome.detail}. The output is off.`;
    return `${program.name} ${outcome.reason}. The output is off.`;
  });

export const startCharge = (plan: ChargePlan, settings: ChargeSettings) => {
  if (state.simulated && simulator) {
    const { cellVolts, minCellVolts } = CHEMISTRIES[settings.chemistry];
    simulator.load = {
      kind: 'battery', emptyVolts: settings.cells * (minCellVolts + 0.5 * (cellVolts - minCellVolts)), fullVolts: plan.voltage,
      ohms: 0.1 * settings.cells, capacityAh: settings.capacityAh, charge: 0.5,
    };
  }
  return startJob({ kind: 'charge', phase: 'checking' }, async (target, signal) => {
    const outcome = await runCharge(target, plan, signal, { onPhase: (phase) => set({ job: { kind: 'charge', phase } }) });
    if (outcome.reason === 'limit') return `Charging stopped: ${outcome.detail}. The output is off.`;
    return outcome.reason === 'full' ? 'The battery is full. The output is off.' : 'Charging stopped. The output is off.';
  });
};
export const dismissError = () => set({ error: null });
export const closeDialog = () => set({ dialog: null });
export const showError = (error: unknown) => set({ error: message(error) });

export function startRecording(): void {
  recording = new Recording();
  set({ recordingSince: Date.now() });
}

export async function stopRecording(): Promise<void> {
  const finished = recording;
  recording = null;
  set({ recordingSince: null });
  if (!finished || finished.length < 2) return;
  try {
    await saveRecording(`Recording ${new Date(finished.time[0]!).toLocaleString()}`, finished);
    set({ historyVersion: state.historyVersion + 1 });
  } catch (error) {
    set({ error: `The recording could not be saved: ${message(error)}` });
  }
}

export function clearGraph(): void {
  live = new Recording(100_000);
  set({ tick: state.tick + 1 });
}

window.addEventListener('beforeunload', (event) => {
  if (!isTauri() && !isRemote && state.device.status === 'connected' && !state.simulated && (state.device.snapshot?.output || recording)) {
    event.preventDefault();
  }
});
