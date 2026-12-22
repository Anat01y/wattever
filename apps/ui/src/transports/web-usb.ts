import type { Transport, TransportHandlers } from '@wattever/core';
import { USB_FILTER } from './web-serial';

const CDC_CONTROL = 0x02;
const CDC_DATA = 0x0a;
const SET_LINE_CODING = 0x20;
const SET_CONTROL_LINE_STATE = 0x22;

/** CDC-ACM over WebUSB, for Chrome on Android where Web Serial has no wired ports. */
export class WebUsbTransport implements Transport {
  readonly label = 'USB (WebUSB)';
  private endpointOut = 0;
  private closing = false;

  constructor(private readonly device: USBDevice) {}

  static async choose(): Promise<WebUsbTransport> {
    return new WebUsbTransport(await navigator.usb.requestDevice({ filters: [USB_FILTER] }));
  }

  async open(handlers: TransportHandlers): Promise<void> {
    this.closing = false;
    const { device } = this;
    await device.open();
    if (!device.configuration) await device.selectConfiguration(1);
    const interfaces = device.configuration!.interfaces;
    const byClass = (code: number) => interfaces.find((i) => i.alternate.interfaceClass === code);
    const control = byClass(CDC_CONTROL);
    const data = byClass(CDC_DATA);
    const input = data?.alternate.endpoints.find((e) => e.direction === 'in');
    const output = data?.alternate.endpoints.find((e) => e.direction === 'out');
    if (!control || !data || !input || !output) throw new Error('This device has no serial interface');
    await device.claimInterface(control.interfaceNumber);
    await device.claimInterface(data.interfaceNumber);

    const setup = { requestType: 'class', recipient: 'interface', index: control.interfaceNumber } as const;
    const coding = new DataView(new ArrayBuffer(7)); // 115200 baud, 1 stop bit, no parity, 8 data bits
    coding.setUint32(0, 115200, true);
    coding.setUint8(6, 8);
    await device.controlTransferOut({ ...setup, request: SET_LINE_CODING, value: 0 }, coding.buffer);
    await device.controlTransferOut({ ...setup, request: SET_CONTROL_LINE_STATE, value: 3 });
    this.endpointOut = output.endpointNumber;
    void this.pump(input.endpointNumber, input.packetSize, handlers);
  }

  async write(bytes: Uint8Array): Promise<void> {
    const result = await this.device.transferOut(this.endpointOut, bytes.slice().buffer as ArrayBuffer);
    if (result.status !== 'ok') throw new Error(`USB write failed: ${result.status}`);
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.device.close().catch(() => undefined);
  }

  private async pump(endpoint: number, packetSize: number, handlers: TransportHandlers) {
    try {
      while (!this.closing) {
        const { data, status } = await this.device.transferIn(endpoint, packetSize);
        if (status === 'stall') await this.device.clearHalt('in', endpoint);
        else if (data?.byteLength) handlers.onData(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      }
    } catch {
      if (!this.closing) handlers.onLost('The supply was unplugged');
    }
  }
}
