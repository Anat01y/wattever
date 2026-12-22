import { isTauri } from '@tauri-apps/api/core';
import { isRemote } from './transports/remote';

/** Caches the public web app. The native apps and the phone remote never use this. */
export async function enableOffline(): Promise<void> {
  if (!import.meta.env.PROD || isTauri() || isRemote || !('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('./sw.js');
    const { active } = await navigator.serviceWorker.ready;
    const used = performance.getEntriesByType('resource').map((entry) => entry.name);
    active?.postMessage({ kind: 'cache', urls: [location.origin + location.pathname, ...used] });
  } catch {
    // Offline use is a bonus; the app works without it.
  }
}
