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

export type Note = 'panel' | 'batteryDamage' | 'batteryAttend';
/** Battery warnings come back the next time the app is opened, because missing one can cost hardware. */
const REMEMBERED: Note[] = ['panel'];
const hidden = new Set<Note>(REMEMBERED.filter((note) => get(`hidden.${note}`) === true));
export const isHidden = (note: Note) => hidden.has(note);
export function hideNote(note: Note): void { hidden.add(note); if (REMEMBERED.includes(note)) put(`hidden.${note}`, true); }

export const isBatteryNoteRead = () => get('batteryNote') === true;
export const markBatteryNoteRead = () => put('batteryNote', true);
