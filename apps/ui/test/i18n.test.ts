// @vitest-environment happy-dom
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LANGUAGES, MESSAGES, detect, setLanguage, t, translateMessage } from '../src/i18n';
import { locale, sourceStrings } from './strings';

const codes = Object.keys(LANGUAGES).filter((code) => code !== 'en');
const strings = sourceStrings();
const names = (text: string) => [...new Set(text.match(/\{\w+\}/g) ?? [])].sort();
afterEach(() => setLanguage('en'));

describe('translation files', () => {
  it('has one file for each listed language', () => {
    expect(readdirSync(join(import.meta.dirname, '../src/locales')).sort()).toEqual(codes.map((code) => `${code}.json`).sort());
  });
  it.each(codes)('%s is complete and keeps every placeholder', (code) => {
    const catalog = locale(code);
    expect(Object.keys(catalog).sort()).toEqual([...strings].sort());
    const wrong = strings.filter((text) => !catalog[text]!.trim() || names(text).join() !== names(catalog[text]!).join());
    expect(wrong).toEqual([]);
  });
});

it('picks the first language the user reads that the app has', () => {
  expect([['xx', 'de-AT'], ['zh-Hant-HK'], ['zh'], ['nn-NO'], ['pt-PT'], ['xx'], ['en-GB', 'de']].map(detect)).toEqual(['de', 'zh-TW', 'zh-CN', 'nb', 'pt', 'en', 'en']);
});

// The core speaks English. If a message there changes, its translation must not silently disappear.
it('recognises real core messages, with their values and nested messages', async () => {
  await setLanguage('de');
  const de = locale('de');
  const cases: [string, string, Record<string, string>][] = [
    ['Voltage 12 V is above your safe limit of 5 V. Change it in Settings if this is intended.', '{name} {value} is above your safe limit of {limit}. Change it in Settings if this is intended.', { name: de.Voltage!, value: '12 V', limit: '5 V' }],
    ['Over-current protection must be 0 to 5.1 A', '{name} must be {min} to {max}', { name: de['Over-current protection']!, min: '0', max: '5.1 A' }],
    ['Current went above 0.3 A', 'Current went above {value}', { value: '0.3 A' }],
    ['OCP protection tripped', '{code} protection tripped', { code: 'OCP' }],
  ];
  for (const [message, text, values] of cases) expect(translateMessage(message)).toBe(t(text, values));
  expect(translateMessage('Step 2: Time must be 0 s to 7 days')).toBe(t('Step {n}: {message}', { n: 2, message: t('Time must be {min} to 7 days', { min: '0 s' }) }));
  expect(translateMessage('OCP protection tripped. The output could not be switched off and MAY STILL BE ON. Check the supply.'))
    .toBe(t(MESSAGES[0], { message: t('{code} protection tripped', { code: 'OCP' }) }));
  expect(translateMessage('Something new')).toBe('Something new');
});

it('keeps figures readable in right-to-left languages', async () => {
  await setLanguage('ar');
  expect(document.documentElement.dir).toBe('rtl');
  expect(t('Enter {min} to {max}', { min: 0, max: '30 V' })).toContain('\u206830 V\u2069');
  expect(t('Set, graph and log a DPS-150 or DPS-150P. Connecting never changes its output.')).toContain('DPS-150 ');
  expect(t('This is above 1C, the usual limit.')).toContain('\u20681C\u2069');
  await setLanguage('en');
  expect([document.documentElement.dir, document.documentElement.lang]).toEqual(['ltr', 'en']);
});
