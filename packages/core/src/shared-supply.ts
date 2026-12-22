import type { Dps150 } from './device';
import {
  Cmd, DEVICE, FrameParser, HOST, PRESET_COUNT, Reg, encodeFrame, encodeSnapshot, float32, readFloat,
  type Frame, type Protections,
} from './protocol';

const PROTECTION_REGS = new Map<number, keyof Protections>([
  [Reg.Ovp, 'ovp'], [Reg.Ocp, 'ocp'], [Reg.Opp, 'opp'], [Reg.Otp, 'otp'], [Reg.Lvp, 'lvp'],
]);
/** A real phone waits for each answer. More than this many waiting frames is a flood. */
const MAX_WAITING = 64;
const text = (value: string) => Uint8Array.from(value, (c) => c.charCodeAt(0));

export interface SharedSupplyOptions {
  /** True while a program or charge owns the supply. Remote changes are then ignored. */
  isBusy: () => boolean;
  /** Called when a remote switches the output off during a program or charge. */
  stopJob: () => void;
  /** Called before a remote switches the output. */
  onOutput?: (on: boolean) => void;
}

/**
 * Presents one connected supply to a remote as if it were the supply itself. Every write
 * goes through Dps150, so host-side limits apply and unknown registers go nowhere.
 */
export class SharedSupply {
  private readonly parser = new FrameParser(HOST);
  private session = false;
  private closed = false;
  private waiting = 0;
  /** Whether the last state the remote received showed a trip. */
  private sawTrip = false;
  private queue: Promise<void> = Promise.resolve();
  private readonly stopSamples: () => void;

  constructor(
    private readonly device: Dps150,
    private readonly send: (bytes: Uint8Array) => void,
    private readonly options: SharedSupplyOptions,
  ) {
    this.stopSamples = device.onSample((s) => {
      if (!this.session) return;
      this.reply(Reg.Measured, Uint8Array.of(...float32(s.voltage), ...float32(s.current), ...float32(s.power)));
    });
  }

  receive(bytes: Uint8Array): void {
    for (const frame of this.parser.push(bytes)) {
      if (this.closed || this.waiting >= MAX_WAITING) return;
      this.waiting++;
      // In order, so a read that follows a write sees its result.
      this.queue = this.queue.then(() => this.handle(frame)).catch(() => undefined).finally(() => { this.waiting--; });
    }
  }

  /** Final: frames that are still waiting are dropped. */
  close(): void {
    this.closed = true;
    this.session = false;
    this.stopSamples();
  }

  private async handle({ cmd, reg, data }: Frame): Promise<void> {
    if (this.closed) return;
    if (cmd === Cmd.Session) this.session = data[0] === 1;
    else if (this.session && cmd === Cmd.Read) this.read(reg);
    // A refused write is not reported: the remote reads back, sees no change and says so.
    else if (this.session && cmd === Cmd.Write) await this.write(reg, data);
  }

  private read(reg: number): void {
    const { info, snapshot, status } = this.device.state;
    if (status !== 'connected' || !info || !snapshot) return;
    if (reg === Reg.Model) this.reply(reg, text(info.model));
    else if (reg === Reg.Hardware) this.reply(reg, text(info.hardware));
    else if (reg === Reg.Firmware) this.reply(reg, text(info.firmware));
    else if (reg === Reg.All) {
      this.sawTrip = snapshot.protection !== 'none';
      this.reply(reg, encodeSnapshot(snapshot));
    }
  }

  private async write(reg: number, data: Uint8Array): Promise<void> {
    const { device } = this;
    if (reg === Reg.Output) this.options.onOutput?.(data[0] === 1);
    if (reg === Reg.Output && data[0] === 0) {
      if (this.options.isBusy()) this.options.stopJob();
      return device.setOutput(false);
    }
    if (this.options.isBusy()) return;
    // The remote asks its user before clearing a trip, but only one it has been shown.
    if (reg === Reg.Output && data[0] === 1) return device.setOutput(true, { clearTrip: this.sawTrip });
    if (data.length === 4) {
      // Undo float32 rounding, which would push 5.1 A just over its own limit.
      const value = +readFloat(data).toFixed(4);
      const protection = PROTECTION_REGS.get(reg);
      if (reg === Reg.VoltageSet) return device.setVoltage(value);
      if (reg === Reg.CurrentSet) return device.setCurrent(value);
      if (protection) return device.setProtection(protection, value);
      const offset = reg - Reg.Preset1Voltage;
      const preset = device.state.snapshot?.presets[offset >> 1];
      if (preset && offset >= 0 && offset < PRESET_COUNT * 2) {
        const rounded = { voltage: +preset.voltage.toFixed(4), current: +preset.current.toFixed(4) };
        return device.setPreset(offset >> 1, { ...rounded, [offset % 2 ? 'current' : 'voltage']: value });
      }
    } else if (data.length === 1) {
      if (reg === Reg.Brightness) return device.setBrightness(data[0]!);
      if (reg === Reg.Volume) return device.setVolume(data[0]!);
      if (reg === Reg.Metering) return device.setMetering(data[0] === 1);
    }
  }

  private reply(reg: number, data: Uint8Array): void {
    this.send(encodeFrame(DEVICE, Cmd.Read, reg, data));
  }
}
