import { parseProgram, type Program } from '@wattever/core';

const KEY = 'wattever.programs';

export const STARTER: Program = {
  name: 'Voltage sweep', repeat: 1, stop: { currentAbove: 1 },
  steps: [
    { kind: 'set', voltage: 1, current: 0.5, seconds: 0 },
    { kind: 'output', on: true },
    { kind: 'sweep', quantity: 'voltage', from: 1, to: 5, step: 0.5, dwellSeconds: 1 },
  ],
};

export function loadPrograms(): Program[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    if (!Array.isArray(saved)) return [];
    return saved.flatMap((item) => {
      try { return [parseProgram(item)]; } catch { return []; }
    });
  } catch {
    return [];
  }
}

export const savePrograms = (programs: Program[]) => localStorage.setItem(KEY, JSON.stringify(programs));
