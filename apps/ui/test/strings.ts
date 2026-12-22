import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const src = join(import.meta.dirname, '../src');
/** Every English text in the source: the first argument of t(), rich() and N(). */
export const sourceStrings = (): string[] => {
  const found = new Set<string>();
  for (const file of readdirSync(src)) {
    if (!/\.tsx?$/.test(file)) continue;
    for (const [, text] of readFileSync(join(src, file), 'utf8').matchAll(/\b(?:t|rich|N)\('((?:[^'\\]|\\.)*)'/g)) found.add(text!);
  }
  return [...found];
};
export const locale = (code: string): Record<string, string> => JSON.parse(readFileSync(join(src, 'locales', `${code}.json`), 'utf8'));
