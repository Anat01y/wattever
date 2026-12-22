import { Channel, invoke } from '@tauri-apps/api/core';
import type { Transport, TransportHandlers } from '@wattever/core';

type SerialEvent = { kind: 'data'; value: number[] } | { kind: 'lost'; value: string };

/** Serial access through the native shell. */
export class TauriSerialTransport implements Transport {
  constructor(readonly label: string) {}

  static ports(): Promise<string[]> {
    return invoke('serial_ports');
  }

  async open(handlers: TransportHandlers): Promise<void> {
    const events = new Channel<SerialEvent>();
    events.onmessage = (event) => {
      if (event.kind === 'data') handlers.onData(Uint8Array.from(event.value));
      else handlers.onLost(event.value);
    };
    // The shell reports failures as plain strings.
    await invoke('serial_open', { path: this.label, events }).catch((e: unknown) => { throw new Error(String(e)); });
  }

  async write(bytes: Uint8Array): Promise<void> {
    await invoke('serial_write', { bytes: Array.from(bytes) }).catch((e: unknown) => { throw new Error(String(e)); });
  }

  async close(): Promise<void> {
    await invoke('serial_close');
  }
}
