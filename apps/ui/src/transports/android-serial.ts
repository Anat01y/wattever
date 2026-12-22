import type { Transport, TransportHandlers } from '@wattever/core';
import { SerialPort, type WatchHandle } from 'tauri-plugin-serialplugin-api';
import { USB_FILTER } from './web-serial';

const matches = (value: string, id: number) =>
  value !== 'Unknown' && (Number(value) === id || parseInt(value, 16) === id);

/** USB host serial in the Android app. Android asks the user for permission on open. */
export class AndroidSerialTransport implements Transport {
  private port: SerialPort | null = null;
  private watch: WatchHandle | null = null;

  constructor(readonly label: string) {}

  static async ports(): Promise<string[]> {
    const ports = await SerialPort.available_ports({ singlePortPerDevice: true });
    return Object.entries(ports)
      .filter(([, info]) => matches(info.vid, USB_FILTER.vendorId) && matches(info.pid, USB_FILTER.productId))
      .map(([path]) => path);
  }

  async open(handlers: TransportHandlers): Promise<void> {
    const port = new SerialPort({ path: this.label, baudRate: 115200, dtr: true, rts: true });
    await port.open();
    this.port = port;
    this.watch = await port.watch({
      onData: (data) => { if (typeof data !== 'string') handlers.onData(data); },
      onDisconnect: () => { if (this.port) handlers.onLost('The supply was unplugged'); },
      onError: (message) => { if (this.port) handlers.onLost(message); },
    }, { decode: false });
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (!this.port) throw new Error('Port is not open');
    await this.port.writeBinary(bytes);
  }

  async close(): Promise<void> {
    const { port, watch } = this;
    this.port = this.watch = null;
    await watch?.unwatch().catch(() => undefined);
    await port?.close();
  }
}
