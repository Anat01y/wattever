import type { Guard } from '@wattever/core';

const get = (key: string): unknown => {
  try { return JSON.parse(localStorage.getItem(`wattever.${key}`) ?? 'null'); } catch { return null; }
};
const put = (key: string, value: unknown) => {
  try { localStorage.setItem(`wattever.${key}`, JSON.stringify(value)); } catch { /* Private mode: lasts until the page closes. */ }
};

let sound = get('sound') !== false;
export const soundOn = () => sound;
export function setSound(on: boolean): void { sound = on; put('sound', on); }

const limit = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
const saved = get('guard') as Partial<Guard> | null;
let guard: Guard = { voltage: limit(saved?.voltage), current: limit(saved?.current) };
export const getGuard = (): Guard => guard;
export function setGuard(next: Guard): void { guard = next; put('guard', next); }

let panel = get('keepPanel') === true;
/** Leave the supply's own buttons and knob working while connected. */
export const keepPanel = () => panel;
export function saveKeepPanel(on: boolean): void { panel = on; put('keepPanel', on); }

export const isBatteryNoteRead = () => get('batteryNote') === true;
export const markBatteryNoteRead = () => put('batteryNote', true);
