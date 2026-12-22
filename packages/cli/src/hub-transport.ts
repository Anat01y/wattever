import type { Transport, TransportHandlers } from '@wattever/core';
import { WebSocket } from 'ws';

/** Reaches a supply that a running `wattever mcp` or `wattever serve` already holds. */
export class HubTransport implements Transport {
  readonly label = 'WattEver on this computer';
  private socket: WebSocket | null = null;

  constructor(private readonly address: { port: number; token: string }) {}

  open(handlers: TransportHandlers): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${this.address.port}/ws`, { headers: { authorization: `Bearer ${this.address.token}` } });
      this.socket = socket;
      socket.on('message', (data, binary) => (binary ? handlers.onData(new Uint8Array(data as Buffer)) : resolve()));
      socket.on('error', reject);
      socket.on('close', (_code, reason) => {
        reject(new Error(String(reason) || 'WattEver closed the connection'));
        if (this.socket) handlers.onLost('WattEver on this computer stopped');
      });
    });
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (this.socket?.readyState !== WebSocket.OPEN) throw new Error('Not connected');
    this.socket.send(bytes);
  }

  async close(): Promise<void> {
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }
}
