import { useSyncExternalStore } from 'react';

export type Theme = 'system' | 'light' | 'dark';
const KEY = 'wattever.theme';
const query = matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();

const read = (): Theme => {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  } catch {
    return 'system';
  }
};
let theme = read();
const apply = () => {
  // An attribute, not an inline style: the build rewrites light-dark() and only sees the stylesheet.
  document.documentElement.dataset.theme = theme;
  for (const listener of listeners) listener();
};
query.addEventListener('change', apply);
apply();

export function setTheme(next: Theme): void {
  theme = next;
  try { localStorage.setItem(KEY, next); } catch { /* Private mode: applies until the page closes. */ }
  apply();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useTheme = () => useSyncExternalStore(subscribe, () => theme);
export const useIsDark = () => useSyncExternalStore(subscribe, () => (theme === 'system' ? query.matches : theme === 'dark'));
