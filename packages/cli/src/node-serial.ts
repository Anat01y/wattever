import { SerialPort } from 'serialport';
import type { Transport, TransportHandlers } from '@wattever/core';

export async function findPorts(): Promise<string[]> {
  const ports = await SerialPort.list();
  return ports
    .filter((p) => p.vendorId?.toLowerCase() === '2e3c' && p.productId?.toLowerCase() === '5740')
    .map((p) => p.path.replace('/dev/tty.', '/dev/cu.'));
}

export class NodeSerialTransport implements Transport {
  readonly label: string;
  private port: SerialPort | null = null;
  private closing = false;

  constructor(path: string) {
    this.label = path;
  }

  open(handlers: TransportHandlers): Promise<void> {
    this.closing = false;
    return new Promise((resolve, reject) => {
      const port = new SerialPort({ path: this.label, baudRate: 115200 }, (error) => {
        if (!error) return resolve();
        // A write to a port that never opened waits forever, so the caller would never see this error.
        this.port = null;
        reject(error);
      });
      port.on('data', (bytes: Buffer) => handlers.onData(new Uint8Array(bytes)));
      port.on('error', (error) => handlers.onLost(error.message));
      port.on('close', () => {
        if (!this.closing) handlers.onLost('Device unplugged');
      });
      this.port = port;
    });
  }

  write(bytes: Uint8Array): Promise<void> {
    const port = this.port;
    if (!port) return Promise.reject(new Error('Port is not open'));
    return new Promise((resolve, reject) => {
      port.write(bytes, (error) => {
        if (error) reject(error);
        else port.drain((drainError) => (drainError ? reject(drainError) : resolve()));
      });
    });
  }

  close(): Promise<void> {
    const port = this.port;
    this.port = null;
    this.closing = true;
    if (!port?.isOpen) return Promise.resolve();
    return new Promise((resolve) => port.close(() => resolve()));
  }
}
