import { isTauri } from '@tauri-apps/api/core';

export const isAndroidApp = isTauri() && /Android/i.test(navigator.userAgent);
export const isDesktopApp = isTauri() && !isAndroidApp;
