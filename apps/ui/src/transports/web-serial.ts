import type { Transport, TransportHandlers } from '@wattever/core';

export const USB_FILTER = { vendorId: 0x2e3c, productId: 0x5740 };

export class WebSerialTransport implements Transport {
  readonly label = 'USB (Web Serial)';
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private loop: Promise<void> | null = null;
  private closing = false;

  constructor(private readonly port: SerialPort) {}

  /** A supply this site was already allowed to use, so reconnecting skips the browser's prompt. */
  static async known(): Promise<WebSerialTransport | null> {
    const ports = (await navigator.serial.getPorts()).filter((port) => {
      const { usbVendorId, usbProductId } = port.getInfo();
      return usbVendorId === USB_FILTER.vendorId && usbProductId === USB_FILTER.productId && (port as { connected?: boolean }).connected !== false;
    });
    return ports.length === 1 ? new WebSerialTransport(ports[0]!) : null;
  }

  static async choose(): Promise<WebSerialTransport> {
    const { vendorId, productId } = USB_FILTER;
    return new WebSerialTransport(
      await navigator.serial.requestPort({ filters: [{ usbVendorId: vendorId, usbProductId: productId }] }),
    );
  }

  async open(handlers: TransportHandlers): Promise<void> {
    this.closing = false;
    await this.port.open({ baudRate: 115200 });
    this.reader = this.port.readable!.getReader() as ReadableStreamDefaultReader<Uint8Array>;
    this.writer = this.port.writable!.getWriter() as WritableStreamDefaultWriter<Uint8Array>;
    this.loop = this.pump(this.reader, handlers);
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (!this.writer) throw new Error('Port is not open');
    await this.writer.write(bytes);
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.reader?.cancel().catch(() => undefined);
    await this.loop;
    this.writer?.releaseLock();
    this.reader = this.writer = null;
    await this.port.close().catch(() => undefined);
  }

  /** Some read errors leave the port open, which would block reconnecting. */
  private lost(handlers: TransportHandlers, reason: string): void {
    this.writer?.releaseLock();
    this.reader = this.writer = null;
    void this.port.close().catch(() => undefined);
    handlers.onLost(reason);
  }

  private async pump(reader: ReadableStreamDefaultReader<Uint8Array>, handlers: TransportHandlers) {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        handlers.onData(value);
      }
      reader.releaseLock();
      if (!this.closing) this.lost(handlers, 'The USB connection closed');
    } catch {
      reader.releaseLock();
      if (!this.closing) this.lost(handlers, 'The supply was unplugged');
    }
  }
}
