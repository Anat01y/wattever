import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Dps150, SimulatedSupply } from '@wattever/core';

const shell = vi.hoisted(() => ({ emit: (_event: unknown) => {}, calls: [] as string[] }));
vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    set onmessage(handler: (event: unknown) => void) { shell.emit = handler; }
  },
  invoke: async (command: string) => {
    shell.calls.push(command);
    return command === 'remote_start' ? { url: 'http://10.0.0.2:8150/', code: '123456' } : undefined;
  },
}));
const { startSharing } = await import('../src/sharing');

let device: Dps150;
beforeEach(async () => {
  shell.calls.length = 0;
  device = new Dps150(new SimulatedSupply({ kind: 'open' }, 1e8), { gapMs: 0, pollMs: 1e8 });
  await device.connect();
});
afterEach(() => device.disconnect());
const options = { isBusy: () => false, stopJob: () => {} };

it('ignores phones leaving after sharing has been turned off', async () => {
  const onChange = vi.fn();
  const stop = await startSharing(() => device, options, onChange);
  shell.emit({ kind: 'joined', id: 1 });
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ phones: 1 }));
  onChange.mockClear();
  await stop();
  shell.emit({ kind: 'left', id: 1 });
  expect(shell.calls).toContain('remote_stop');
  expect(onChange).not.toHaveBeenCalled();
});

it('turns phones away when no supply is connected', async () => {
  const onChange = vi.fn();
  await startSharing(() => null, options, onChange);
  shell.emit({ kind: 'joined', id: 7 });
  expect(shell.calls).toContain('remote_kick');
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ phones: 0 }));
});

it('asks before a new phone joins, and stops asking once answered or gone', async () => {
  const onChange = vi.fn();
  await startSharing(() => device, options, onChange);
  const asking = () => onChange.mock.lastCall![0].asking.map((a: { id: number }) => a.id);
  shell.emit({ kind: 'asking', id: 1, address: '10.0.0.5' });
  shell.emit({ kind: 'asking', id: 2, address: '10.0.0.6' });
  expect(asking()).toEqual([1, 2]);
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ phones: 0 }));
  shell.emit({ kind: 'left', id: 1 });
  shell.emit({ kind: 'joined', id: 2 });
  expect(asking()).toEqual([]);
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ phones: 1 }));
});
