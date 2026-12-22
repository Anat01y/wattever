import { expect, it } from 'vitest';
import { Dps150 } from '@wattever/core';
import { NodeSerialTransport } from '../src/node-serial';

// The goodbye message used to wait forever on a port that never opened, so the CLI exited silently with success.
it('reports a port that cannot be opened', async () => {
  const device = new Dps150(new NodeSerialTransport('/dev/wattever-no-such-port'));
  await expect(device.connect()).rejects.toThrow(/cannot open|No such file|File not found/i);
  expect(device.state.status).toBe('disconnected');
}, 3000);
