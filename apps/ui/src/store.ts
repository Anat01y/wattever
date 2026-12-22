import { useSyncExternalStore } from 'react';
import {
  Dps150, Recording, SimulatedSupply, TripLatchedError,
  type DeviceState, type SimulatedLoad, type Transport,
} from '@wattever/core';
import { isTauri } from '@tauri-apps/api/core';
import { saveRecording } from './history';
import { TauriSerialTransport } from './transports/tauri-serial';
import { WebSerialTransport } from './transports/web-serial';
import { WebUsbTransport } from './transports/web-usb';

const IDLE: DeviceState = { status: 'disconnected', info: null, snapshot: null, lostReason: null };

export interface AppState {
  device: DeviceState;
  simulated: boolean;
  /** Raised for every new sample so graphs redraw. */
  tick: number;
  recordingSince: number | null;
  /** Bumped when saved recordings change. */
  historyVersion: number;
  error: string | null;
  dialog: null | { kind: 'trip'; protection: string } | { kind: 'disconnect'; quit?: boolean };
}

let state: AppState = {
  device: IDLE, simulated: false, tick: 0, recordingSince: null, historyVersion: 0, error: null, dialog: null,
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
    if (deviceState.status === 'disconnected' && recording) void stopRecording();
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
  const ports = await TauriSerialTransport.ports();
  if (!ports.length) throw new Error('No supply found. Check that a data cable is in the micro-USB port.');
  if (ports.length > 1) throw new Error('More than one supply is connected. Unplug the others and try again.');
  return new TauriSerialTransport(ports[0]!);
}

export async function connectUsb(): Promise<void> {
  try {
    await connect(await chooseUsb(), false);
  } catch (error) {
    // The user closing the browser's device picker is not an error.
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) set({ error: message(error) });
  }
}

export async function connectSimulator(): Promise<void> {
  simulator = new SimulatedSupply({ kind: 'resistor', ohms: 10 });
  await connect(simulator, true);
}

export function setSimulatedLoad(load: SimulatedLoad): void {
  if (simulator) simulator.load = load;
}

export function requestDisconnect(): void {
  if (state.device.snapshot?.output) set({ dialog: { kind: 'disconnect' } });
  else void disconnect(false);
}

export async function disconnect(outputOff: boolean): Promise<void> {
  const quit = state.dialog?.kind === 'disconnect' && state.dialog.quit;
  set({ dialog: null });
  const ok = await run((d) => d.disconnect({ outputOff }));
  if (quit && ok) await quitApp();
}

async function quitApp(): Promise<void> {
  await stopRecording();
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().destroy();
}

if (isTauri()) {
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

export const toggleOutput = () => run((d) => d.setOutput(!d.state.snapshot?.output));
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
  if (!isTauri() && state.device.status === 'connected' && !state.simulated && (state.device.snapshot?.output || recording)) {
    event.preventDefault();
  }
});
