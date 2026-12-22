import {
  Cmd, DEVICE, FrameParser, HOST, Reg, SNAPSHOT_LENGTH, encodeFrame, float32, readFloat,
  type Frame,
} from './protocol';
import type { Transport, TransportHandlers } from './transport';

export type SimulatedLoad =
  | { kind: 'open' }
  | { kind: 'resistor'; ohms: number }
  | { kind: 'battery'; emptyVolts: number; fullVolts: number; ohms: number; capacityAh: number; charge: number };

const text = (value: string) => Uint8Array.from(value, (c) => c.charCodeAt(0));

/** Byte-level DPS-150P stand-in, seeded with values captured from real hardware. */
export class SimulatedSupply implements Transport {
  readonly label = 'Simulated DPS-150P';
  load: SimulatedLoad;
  output = false;
  protection = 0;
  mode = 1;
  inputVoltage = 19.7;
  temperature = 27.5;
  ampHours = 0;
  wattHours = 0;
  measured = { voltage: 0, current: 0, power: 0 };
  /** Every host frame received, for tests. */
  readonly received: Frame[] = [];
  /** Test hook: return true to lose a frame, as the real supply sometimes does. */
  dropFrame: ((frame: Frame) => boolean) | null = null;

  private readonly floats = new Map<number, number>([
    [Reg.VoltageSet, 5], [Reg.CurrentSet, 1],
    ...Array.from({ length: 6 }, (_, i): [number, number][] => [
      [Reg.Preset1Voltage + i * 2, [3.3, 5, 9, 12, 15, 19][i]!],
      [Reg.Preset1Voltage + i * 2 + 1, 1],
    ]).flat(),
    [Reg.Ovp, 30], [Reg.Ocp, 5.1], [Reg.Opp, 150], [Reg.Otp, 80], [Reg.Lvp, 4.8],
  ]);
  private readonly bytes = new Map<number, number>([[Reg.Brightness, 10], [Reg.Volume, 1], [Reg.Metering, 1]]);
  private readonly parser = new FrameParser(HOST);
  private handlers: TransportHandlers | null = null;
  private session = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(load: SimulatedLoad = { kind: 'resistor', ohms: 10 }, private readonly periodMs = 500) {
    this.load = load;
  }

  async open(handlers: TransportHandlers): Promise<void> {
    this.handlers = handlers;
    this.timer = setInterval(() => this.tick(this.periodMs / 1000), this.periodMs);
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.handlers = null;
  }

  /** Simulates pulling the cable. The output keeps its state, like the real supply. */
  unplug(): void {
    const handlers = this.handlers;
    void this.close();
    this.session = false;
    handlers?.onLost('Device unplugged');
  }

  async write(bytes: Uint8Array): Promise<void> {
    for (const frame of this.parser.push(bytes)) {
      if (this.dropFrame?.(frame)) continue;
      this.received.push(frame);
      this.handle(frame);
    }
  }

  /** Advances the electrical model, then pushes telemetry. */
  tick(seconds: number): void {
    this.solve();
    const { voltage, current, power } = this.measured;
    const target = 27.5 + power * 0.25;
    this.temperature += (target - this.temperature) * Math.min(1, seconds / 60);
    if (this.bytes.get(Reg.Metering)) {
      this.ampHours += (current * seconds) / 3600;
      this.wattHours += (power * seconds) / 3600;
    }
    if (this.load.kind === 'battery' && this.output) {
      this.load.charge = Math.min(1, this.load.charge + (current * seconds) / 3600 / this.load.capacityAh);
    }
    if (!this.session) return;
    this.reply(Reg.Measured, Uint8Array.of(...float32(voltage), ...float32(current), ...float32(power)));
    for (const reg of [Reg.AmpHours, Reg.WattHours, Reg.InputVoltage, Reg.MaxVoltage, Reg.MaxCurrent, Reg.Temperature]) {
      this.reply(reg, float32(this.floatOf(reg)));
    }
  }

  private solve(): void {
    if (!this.output) {
      // The real supply measures its terminals, so a battery shows even with the output off.
      const voltage = this.load.kind === 'battery' ? this.load.emptyVolts + (this.load.fullVolts - this.load.emptyVolts) * this.load.charge : 0;
      this.measured = { voltage, current: 0, power: 0 };
      return;
    }
    const limitV = Math.min(this.floatOf(Reg.VoltageSet), this.inputVoltage - 0.2);
    const limitI = this.floatOf(Reg.CurrentSet);
    let emf = 0;
    let ohms = Infinity;
    if (this.load.kind === 'resistor') ohms = Math.max(this.load.ohms, 0.001);
    if (this.load.kind === 'battery') {
      ohms = this.load.ohms;
      emf = this.load.emptyVolts + (this.load.fullVolts - this.load.emptyVolts) * this.load.charge;
    }
    const wanted = Math.max(0, (limitV - emf) / ohms);
    const constantCurrent = wanted > limitI;
    const current = constantCurrent ? limitI : wanted;
    const voltage = constantCurrent ? emf + current * ohms : Math.max(limitV, emf);
    this.mode = constantCurrent ? 0 : 1;
    this.measured = { voltage, current, power: voltage * current };

    if (voltage > this.floatOf(Reg.Ovp)) this.trip(1);
    else if (current > this.floatOf(Reg.Ocp)) this.trip(2);
    else if (voltage * current > this.floatOf(Reg.Opp)) this.trip(3);
    else if (this.temperature > this.floatOf(Reg.Otp)) this.trip(4);
  }

  private trip(code: number): void {
    this.protection = code;
    this.output = false;
    this.measured = { voltage: 0, current: 0, power: 0 };
  }

  private handle({ cmd, reg, data }: Frame): void {
    if (cmd === Cmd.Session) {
      this.session = data[0] === 1;
      return;
    }
    if (!this.session) return;
    if (cmd === Cmd.Read) {
      this.reply(reg, this.valueOf(reg));
      return;
    }
    if (reg === Reg.Output) {
      this.output = data[0] === 1;
      if (this.output) this.protection = 0;
      this.solve();
    } else if (this.floats.has(reg) && data.length === 4) {
      this.floats.set(reg, readFloat(data)); // Stored unchecked, like the real supply.
      this.solve();
    } else if (this.bytes.has(reg) && data.length === 1) {
      this.bytes.set(reg, data[0]!);
    }
  }

  private floatOf(reg: number): number {
    switch (reg) {
      case Reg.InputVoltage: return this.inputVoltage;
      case Reg.Temperature: return this.temperature;
      case Reg.AmpHours: return this.ampHours;
      case Reg.WattHours: return this.wattHours;
      case Reg.MaxVoltage: return this.inputVoltage - 0.2;
      case Reg.MaxCurrent: return 5.1;
      default: return this.floats.get(reg) ?? 0;
    }
  }

  private valueOf(reg: number): Uint8Array {
    switch (reg) {
      case Reg.Model: return text('DPS-150P');
      case Reg.Hardware: return text('V1.0');
      case Reg.Firmware: return text('V1.6');
      case Reg.Output: return Uint8Array.of(this.output ? 1 : 0);
      case Reg.Protection: return Uint8Array.of(this.protection);
      case Reg.Mode: return Uint8Array.of(this.mode);
      case Reg.All: return this.snapshot();
    }
    const byte = this.bytes.get(reg);
    return byte === undefined ? float32(this.floatOf(reg)) : Uint8Array.of(byte);
  }

  private snapshot(): Uint8Array {
    const out = new Uint8Array(SNAPSHOT_LENGTH);
    const view = new DataView(out.buffer);
    const { voltage, current, power } = this.measured;
    const leading = [this.inputVoltage, this.floatOf(Reg.VoltageSet), this.floatOf(Reg.CurrentSet), voltage, current, power, this.temperature];
    leading.forEach((value, i) => view.setFloat32(i * 4, value, true));
    for (let i = 0; i < 17; i++) view.setFloat32(28 + i * 4, this.floatOf(Reg.Preset1Voltage + i), true);
    out.set([this.bytes.get(Reg.Brightness)!, this.bytes.get(Reg.Volume)!, this.bytes.get(Reg.Metering)!], 96);
    view.setFloat32(99, this.ampHours, true);
    view.setFloat32(103, this.wattHours, true);
    out.set([this.output ? 1 : 0, this.protection, this.mode, 1], 107);
    [this.inputVoltage - 0.2, 5.1, 30, 5.1, 153, 99, 30].forEach((value, i) => view.setFloat32(111 + i * 4, value, true));
    return out;
  }

  private reply(reg: number, data: Uint8Array): void {
    this.handlers?.onData(encodeFrame(DEVICE, Cmd.Read, reg, data));
  }
}
