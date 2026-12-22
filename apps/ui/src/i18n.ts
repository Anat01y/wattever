import { Fragment, createElement, useSyncExternalStore, type ReactNode } from 'react';

/** Every language the app speaks, by its own name. To add one, list it here and add `locales/<code>.json`. */
export const LANGUAGES: Record<string, string> = {
  id: 'Bahasa Indonesia', cs: 'Čeština', da: 'Dansk', de: 'Deutsch', en: 'English', es: 'Español', fr: 'Français', it: 'Italiano',
  hu: 'Magyar', nl: 'Nederlands', nb: 'Norsk bokmål', pl: 'Polski', pt: 'Português (Brasil)', ro: 'Română', fi: 'Suomi', sv: 'Svenska',
  vi: 'Tiếng Việt', tr: 'Türkçe', el: 'Ελληνικά', bg: 'Български', ru: 'Русский', uk: 'Українська', he: 'עברית', ar: 'العربية', fa: 'فارسی',
  hi: 'हिन्दी', th: 'ไทย', ko: '한국어', ja: '日本語', 'zh-CN': '简体中文', 'zh-TW': '繁體中文',
};
const RTL = new Set(['ar', 'fa', 'he']);
const KEY = 'wattever.language';

type Catalog = Record<string, string>;
type Values = Record<string, string | number>;
const files = import.meta.glob<{ default: Catalog }>('./locales/*.json');

/** The first of the user's languages that the app has. */
export function detect(wanted: readonly string[]): string {
  for (const tag of wanted) {
    const lower = tag.toLowerCase();
    const base = lower.split('-')[0]!;
    if (base === 'zh') return /hant|tw|hk|mo/.test(lower) ? 'zh-TW' : 'zh-CN';
    const code = { no: 'nb', nn: 'nb', iw: 'he', in: 'id' }[base] ?? base;
    if (code in LANGUAGES) return code;
  }
  return 'en';
}

const saved = (() => {
  try { return localStorage.getItem(KEY); } catch { return null; }
})();
/** Null follows the device. */
let choice: string | null = saved !== null && saved in LANGUAGES ? saved : null;
let active = 'en';
let catalog: Catalog = {};
const listeners = new Set<() => void>();

const isolate = (text: string) => `\u2068${text}\u2069`;
/** In right-to-left text, "5 V" would otherwise be shown as "V 5". Figures inside names such as DPS-150 stay part of the name. */
const QUANTITY = /(?<![A-Za-z\d-])[-−+]?\d[\d.,]*(?:[ \u00a0](?:mAh|mWh|Ah|Wh|mA|°C|min|V|A|W|s|h)(?![A-Za-z])|C(?![A-Za-z]))?/g;

const bidi = (text: string) => (/[\u0590-\u08ff]/.test(text) ? text.replace(QUANTITY, isolate) : isolate(text));

async function load(code: string): Promise<void> {
  const next = code === 'en' ? {} : (await files[`./locales/${code}.json`]!()).default;
  catalog = RTL.has(code) ? Object.fromEntries(Object.entries(next).map(([k, v]) => [k, bidi(v)])) : next;
  active = code;
  document.documentElement.lang = code;
  document.documentElement.dir = RTL.has(code) ? 'rtl' : 'ltr';
  for (const listener of listeners) listener();
}

let latest = 0;
/** Throws when the language file cannot be fetched, and then keeps the current language. */
export async function setLanguage(next: string | null): Promise<void> {
  const before = choice;
  const turn = ++latest;
  choice = next;
  try {
    const code = next ?? detect(navigator.languages);
    const file = code === 'en' ? null : files[`./locales/${code}.json`]!();
    await file;
    if (turn !== latest) return; // Another choice was made while this one loaded.
    await load(code);
    try { if (next) localStorage.setItem(KEY, next); else localStorage.removeItem(KEY); } catch { /* Private mode: lasts until the page closes. */ }
  } catch (error) {
    if (turn === latest) choice = before;
    throw error;
  }
}

/** Resolves once the first screen can be shown in the right language. Falls back to English. */
export const languageReady = load(choice ?? detect(navigator.languages)).catch(() => undefined);

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
/** Redraws the component when the language changes. */
export const useLanguage = () => useSyncExternalStore(subscribe, () => active);
export const languageChoice = () => choice;

/** Marks a string for translation without translating it yet. */
export const N = <T extends string>(text: T): T => text;

const fill = (text: string, values: Values) => text.replace(/\{(\w+)\}/g, (whole, name: string) => {
  const value = values[name];
  return value === undefined ? whole : RTL.has(active) ? isolate(String(value)) : String(value);
});

/** Translates an English text. A missing translation shows the English. */
export const t = (text: string, values: Values = {}): string => fill(catalog[text] ?? text, values);

/** Like `t`, with elements such as links in place of the names in braces. */
export const rich = (text: string, nodes: Record<string, ReactNode>): ReactNode[] =>
  (catalog[text] ?? text).split(/\{(\w+)\}/).map((part, i) => createElement(Fragment, { key: i }, i % 2 ? nodes[part] : part));

/**
 * Messages from the core and the native shell. Those stay in English, which the command line shows too,
 * and are recognised here. More specific ones come first.
 */
export const MESSAGES = [
  N('{message}. The output could not be switched off and MAY STILL BE ON. Check the supply.'),
  N('Step {n}: {message}'),
  N('This is not a WattEver program: {message}'),
  N('{name} {value} is above your safe limit of {limit}. Change it in Settings if this is intended.'),
  N('Charge current must be above 0 and at most {limit}'),
  N('Charge current is too high: at most {limit} for this battery'),
  N('Repeat must be {min} to {max}'),
  N('Time must be {min} to 7 days'),
  N('Capacity must be {min} to {max}'),
  N('{name} must be {min} to {max}'),
  N('"{name}" must be a number, 0 or more, or empty'),
  N('This pack needs {value}, but the supply can only give {limit} now'),
  N('Battery reads {value}, below the safe minimum of {limit}. Check the cell count, wiring and battery'),
  N('Clear the {code} trip before starting a charge'),
  N('Output tripped immediately: {code}'),
  N('{code} protection tripped'),
  N('Voltage went above {value}'),
  N('Current went above {value}'),
  N('Supply temperature went above {value}'),
  N('Current fell below {value}'),
  N('{value} delivered'),
  N('Unsupported device: {model}'),
  N('Could not open {path}: {detail}'),
  N('Could not save: {detail}'),
  N('Sweep step must be greater than 0'),
  N('Sweep has too many points'),
  N('Add at least one step'),
  N('Connection lost'),
  N('Not connected'),
  N('The output was switched off outside the program'),
  N('Total time reached'),
  N('Cells must be a whole number, 1 or more'),
  N('Turn the output off before starting a charge'),
  N('The output was switched off during the charge'),
  N('No battery detected, or it is already full'),
  N('Safety time limit reached'),
  N('Safety charge limit reached'),
  N('The current stopped suddenly, so the battery is not known to be full. Check its connection; its own protection may also have opened'),
  N('This is not a WattEver recording (JSON expected)'),
  N('This is not a WattEver recording'),
  N('This recording has no data'),
  N('This recording has times out of order'),
  N('The supply did not turn its output on'),
  N('The supply did not accept the change. Try again, and check the USB cable if it keeps happening.'),
  N('The supply is not responding'),
  N('The supply was unplugged'),
  N('The USB connection closed'),
  N('This device has no serial interface'),
  N('That port is not a supported supply'),
  N('This computer is not on a network'),
  N('No supply found. Check that a data cable is in the micro-USB port.'),
  N('More than one supply is connected. Unplug the others and try again.'),
  N('Close other WattEver tabs first, then try again'),
  N('That recording no longer exists'),
  N('That file is too large'),
  N('That pairing code is not right.'),
  N('Too many wrong codes. Turn sharing off and on again on the computer.'),
  N('Too many phones are connected.'),
  N('The computer did not allow this phone.'),
  N('The computer refused the connection.'),
  N('Could not reach the computer. Check that sharing is on.'),
  N('The computer stopped sharing or the Wi-Fi dropped'),
  N('Not connected to the computer'),
  // Names that appear inside the messages above.
  N('Voltage'), N('Current'), N('Brightness'), N('Volume'), N('Time'), N('Repeat'), N('Capacity'),
  N('Over-voltage protection'), N('Over-current protection'), N('Over-power protection'), N('Over-temperature protection'), N('Low input voltage protection'),
  N('Current above'), N('Current below'), N('Voltage above'), N('Supply temperature above'), N('Charge delivered'), N('Total time'),
] as const;

const NUMBERS = new Set(['value', 'limit', 'min', 'max', 'n']);
const patterns = MESSAGES.filter((m) => m.includes('{')).map((text) => {
  const names: string[] = [];
  const source = text.split(/\{(\w+)\}/).map((part, i) => {
    if (i % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    names.push(part);
    return NUMBERS.has(part) ? '(-?\\d[\\d.]*(?: \\S+)?)' : '(.+?)';
  }).join('');
  return { text, names, regex: new RegExp(`^${source}$`, 's') };
});
const known = new Set<string>(MESSAGES);

/** Translates a finished English message from the core, including any message inside it. Unknown ones stay as they are. */
export function translateMessage(message: string): string {
  if (active === 'en') return message;
  if (known.has(message)) return t(message);
  for (const { text, names, regex } of patterns) {
    const match = regex.exec(message);
    if (match) return t(text, Object.fromEntries(names.map((name, i) => [name, NUMBERS.has(name) ? match[i + 1]! : translateMessage(match[i + 1]!)])));
  }
  return message;
}
