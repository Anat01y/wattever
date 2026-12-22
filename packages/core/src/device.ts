import {
  FrameParser, PRESET_COUNT, Reg, decodeSnapshot, float32, readFloat, readFrame, readText,
  sessionFrame, toProtection, writeFrame,
  type Frame, type Preset, type Protections, type Snapshot,
} from './protocol';
import { quiet } from './quantity';
import type { Transport } from './transport';

export const LIMITS = {
  voltage: [0, 30],
  current: [0, 5.1],
  ovp: [0, 30],
  ocp: [0, 5.1],
  opp: [0, 150],
  otp: [0, 99],
  lvp: [0, 30],
  brightness: [0, 10],
  volume: [0, 10],
} as const satisfies Record<string, readonly [number, number]>;
export type LimitName = keyof typeof LIMITS;

export const LIMIT_LABELS: Record<LimitName, { label: string; unit: string }> = {
  voltage: { label: 'Voltage', unit: ' V' },
  current: { label: 'Current', unit: ' A' },
  ovp: { label: 'Over-voltage protection', unit: ' V' },
  ocp: { label: 'Over-current protection', unit: ' A' },
  opp: { label: 'Over-power protection', unit: ' W' },
  otp: { label: 'Over-temperature protection', unit: ' °C' },
  lvp: { label: 'Low input voltage protection', unit: ' V' },
  brightness: { label: 'Brightness', unit: '' },
  volume: { label: 'Volume', unit: '' },
};

/** Ceilings the user sets for the project on the bench, below what the supply can do. */
export interface Guard {
  voltage: number | null;
  current: number | null;
}

export interface DeviceInfo {
  model: string;
  hardware: string;
  firmware: string;
}

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

export interface DeviceState {
  status: ConnectionStatus;
  info: DeviceInfo | null;
  snapshot: Snapshot | null;
  /** True when sessions are opened only briefly, so the front panel stays usable. */
  panelMode: boolean;
  /** Set when the link dropped unexpectedly. The output may still be on. */
  lostReason: string | null;
}

export interface Sample {
  time: number;
  voltage: number;
  current: number;
  power: number;
}

export interface DeviceOptions {
  /** Minimum gap between frames. The supply drops frames that arrive too close together. */
  gapMs?: number;
  replyTimeoutMs?: number;
  pollMs?: number;
  /** Time between readings in panel mode. */
  panelPollMs?: number;
}

export class TripLatchedError extends Error {
  constructor(readonly protection: string) {
    super(`${protection} protection has tripped. Turning the output on also clears the trip.`);
    this.name = 'TripLatchedError';
  }
}

export function checkLimit(name: LimitName, value: number): number {
  const [min, max] = LIMITS[name];
  if (!Number.isFinite(value) || value < min || value > max) {
    const { label, unit } = LIMIT_LABELS[name];
    throw new RangeError(`${label} must be ${min} to ${max}${unit}`);
  }
  return value;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const near = (a: number, b: number) => Math.abs(a - b) < 0.0006; // Finer than the 1 mV and 1 mA steps, so a dropped change is noticed.

export class Dps150 {
  state: DeviceState = { status: 'disconnected', info: null, snapshot: null, panelMode: false, lostReason: null };

  /** Applies to every setpoint and to switching on, whoever asks: user, program, charge or phone. */
  guard: Guard = { voltage: null, current: null };

  private readonly parser = new FrameParser();
  private readonly waiters = new Map<number, (frame: Frame) => void>();
  private readonly stateListeners = new Set<(state: DeviceState) => void>();
  private readonly sampleListeners = new Set<(sample: Sample) => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly gapMs: number;
  private readonly replyTimeoutMs: number;
  private readonly pollMs: number;
  private readonly panelPollMs: number;
  private sessionOpen = false;

  constructor(readonly transport: Transport, options: DeviceOptions = {}) {
    this.gapMs = options.gapMs ?? 50;
    this.replyTimeoutMs = options.replyTimeoutMs ?? 700;
    this.pollMs = options.pollMs ?? 1000;
    this.panelPollMs = options.panelPollMs ?? 2000;
  }

  onState(listener: (state: DeviceState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onSample(listener: (sample: Sample) => void): () => void {
    this.sampleListeners.add(listener);
    return () => this.sampleListeners.delete(listener);
  }

  /** Opens a session and reads everything. Never changes a setting or the output. */
  async connect(): Promise<void> {
    if (this.state.status !== 'disconnected') throw new Error('Already connected');
    this.parser.reset();
    this.sessionOpen = false;
    this.update({ status: 'connecting', info: null, snapshot: null, panelMode: false, lostReason: null });
    try {
      await this.transport.open({
        onData: (bytes) => this.receive(bytes),
        onLost: (reason) => this.lost(reason),
      });
      const model = readText((await this.read(Reg.Model)).data);
      if (!model.startsWith('DPS-150')) {
        throw new Error(`Unsupported device: ${model || 'unknown model'}`);
      }
      const hardware = readText((await this.read(Reg.Hardware)).data);
      const firmware = readText((await this.read(Reg.Firmware)).data);
      this.update({ info: { model, hardware, firmware } });
      await this.refresh();
      this.assertStillConnecting();
      this.update({ status: 'connected' });
      this.schedulePoll();
    } catch (error) {
      await this.release();
      throw error;
    }
  }

  /** Closes the session, which unlocks the front panel. Leaves the output alone unless asked. */
  async disconnect(options: { outputOff?: boolean } = {}): Promise<void> {
    if (this.state.status !== 'connected') return;
    if (options.outputOff) await this.setOutput(false);
    await this.release();
  }

  /**
   * The front panel is locked while a session is open. Panel mode opens one only for each
   * exchange, at the cost of a reading every couple of seconds instead of two a second.
   */
  async setPanelMode(on: boolean): Promise<void> {
    if (this.state.status !== 'connected') throw new Error('Not connected');
    this.update({ panelMode: on });
    await this.refresh();
    this.schedulePoll();
  }

  refresh(): Promise<Snapshot> {
    return this.enqueue(() => this.readAll());
  }

  private async readAll(): Promise<Snapshot> {
    const raw = decodeSnapshot((await this.exchange(Reg.All)).data);
    const snapshot = { ...raw, ...quiet(raw.current, raw.power) };
    this.update({ snapshot });
    // The supply pushes readings only during a session, so panel mode samples snapshots.
    if (this.state.panelMode) this.emitSample(snapshot.voltage, snapshot.current, snapshot.power);
    return snapshot;
  }

  async setVoltage(volts: number): Promise<void> {
    checkLimit('voltage', volts);
    this.checkGuard('voltage', volts);
    await this.writeVerified(Reg.VoltageSet, float32(volts), (s) => near(s.voltageSet, volts));
  }

  async setCurrent(amps: number): Promise<void> {
    checkLimit('current', amps);
    this.checkGuard('current', amps);
    await this.writeVerified(Reg.CurrentSet, float32(amps), (s) => near(s.currentSet, amps));
  }

  /** Changes both without the load ever seeing the old high voltage with the new high current. */
  async setBoth(volts: number, amps: number): Promise<void> {
    checkLimit('voltage', volts);
    checkLimit('current', amps);
    if (volts < (this.state.snapshot?.voltageSet ?? 0)) {
      await this.setVoltage(volts);
      await this.setCurrent(amps);
    } else {
      await this.setCurrent(amps);
      await this.setVoltage(volts);
    }
  }

  async setPreset(index: number, preset: Preset): Promise<void> {
    if (!Number.isInteger(index) || index < 0 || index >= PRESET_COUNT) {
      throw new RangeError(`Preset must be 0 to ${PRESET_COUNT - 1}`);
    }
    checkLimit('voltage', preset.voltage);
    checkLimit('current', preset.current);
    const reg = Reg.Preset1Voltage + index * 2;
    await this.writeVerified(reg, float32(preset.voltage), (s) => near(s.presets[index]!.voltage, preset.voltage));
    await this.writeVerified(reg + 1, float32(preset.current), (s) => near(s.presets[index]!.current, preset.current));
  }

  async setProtection(name: keyof Protections, value: number): Promise<void> {
    checkLimit(name, value);
    const reg = { ovp: Reg.Ovp, ocp: Reg.Ocp, opp: Reg.Opp, otp: Reg.Otp, lvp: Reg.Lvp }[name];
    await this.writeVerified(reg, float32(value), (s) => near(s.protections[name], value));
  }

  async setBrightness(level: number): Promise<void> {
    checkLimit('brightness', level);
    await this.writeVerified(Reg.Brightness, Uint8Array.of(level), (s) => s.brightness === level);
  }

  async setVolume(level: number): Promise<void> {
    checkLimit('volume', level);
    await this.writeVerified(Reg.Volume, Uint8Array.of(level), (s) => s.volume === level);
  }

  async setMetering(on: boolean): Promise<void> {
    await this.writeVerified(Reg.Metering, Uint8Array.of(on ? 1 : 0), (s) => s.metering === on);
  }

  /**
   * Switching on is sent once and never retried: the output may have tripped straight
   * away, and a repeat would clear that trip and re-energise the load. Check, command and
   * read-back are one queued job, so a double press cannot slip past the check.
   */
  async setOutput(on: boolean, options: { clearTrip?: boolean } = {}): Promise<void> {
    if (!on) {
      await this.writeVerified(Reg.Output, Uint8Array.of(0), (s) => !s.output, 3);
      return;
    }
    await this.enqueue(async () => {
      const before = await this.readAll();
      if (before.protection !== 'none' && !options.clearTrip) throw new TripLatchedError(before.protection);
      if (before.output) return;
      this.checkGuard('voltage', before.voltageSet);
      this.checkGuard('current', before.currentSet);
      // Until the read-back says otherwise, assume it is on. If the link drops here, it may be.
      this.update({ snapshot: { ...before, output: true } });
      await this.send(writeFrame(Reg.Output, Uint8Array.of(1)));
      const after = await this.readAll();
      if (after.protection !== 'none') throw new Error(`Output tripped immediately: ${after.protection}`);
      if (!after.output) throw new Error('The supply did not turn its output on');
    });
  }

  private checkGuard(name: 'voltage' | 'current', value: number): void {
    const limit = this.guard[name];
    if (limit === null || value <= limit + 0.0005) return;
    const { label, unit } = LIMIT_LABELS[name];
    throw new RangeError(`${label} ${+value.toFixed(3)}${unit} is above your safe limit of ${limit}${unit}. Change it in Settings if this is intended.`);
  }

  /** One queued job, so a retry can never overwrite a newer change. */
  private writeVerified(
    reg: number, data: Uint8Array, applied: (s: Snapshot) => boolean, attempts = 2,
  ): Promise<void> {
    return this.enqueue(async () => {
      for (let attempt = 0; attempt < attempts; attempt++) {
        await this.send(writeFrame(reg, data));
        if (applied(await this.readAll())) return;
      }
      throw new Error('The supply did not accept the change. Try again, and check the USB cable if it keeps happening.');
    });
  }

  private read(reg: number): Promise<Frame> {
    return this.enqueue(() => this.exchange(reg));
  }

  /** Only inside a queued job. */
  private async exchange(reg: number, attempts = 3): Promise<Frame> {
    for (let attempt = 0; attempt < attempts; attempt++) {
      // No answer may mean the supply missed the session opening, not just the read.
      if (attempt > 0) await this.send(sessionFrame(true));
      const reply = this.waitFor(reg);
      await this.send(readFrame(reg));
      const frame = await reply;
      if (frame) return frame;
    }
    throw new Error('The supply is not responding');
  }

  private waitFor(reg: number): Promise<Frame | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(reg);
        resolve(null);
      }, this.replyTimeoutMs + this.gapMs);
      this.waiters.set(reg, (frame) => {
        clearTimeout(timer);
        this.waiters.delete(reg);
        resolve(frame);
      });
    });
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(() => {
      if (this.state.status === 'disconnected') throw new Error('Not connected');
      return this.inSession(job);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async inSession<T>(job: () => Promise<T>): Promise<T> {
    if (!this.sessionOpen) {
      await this.send(sessionFrame(true));
      this.sessionOpen = true;
    }
    try {
      return await job();
    } finally {
      if (this.state.panelMode && this.state.status === 'connected') {
        this.sessionOpen = false;
        await this.send(sessionFrame(false));
      }
    }
  }

  private emitSample(voltage: number, current: number, power: number): void {
    const sample = { time: Date.now(), voltage, current, power };
    for (const listener of this.sampleListeners) listener(sample);
  }

  private async send(bytes: Uint8Array): Promise<void> {
    if (this.state.status === 'disconnected') throw new Error('Not connected');
    await this.transport.write(bytes);
    if (this.gapMs > 0) await sleep(this.gapMs);
  }

  private receive(bytes: Uint8Array): void {
    for (const frame of this.parser.push(bytes)) {
      this.applyTelemetry(frame);
      this.waiters.get(frame.reg)?.(frame);
    }
  }

  private applyTelemetry({ reg, data }: Frame): void {
    const current = this.state.snapshot;
    if (!current) return;
    const patch = (change: Partial<Snapshot>) => this.update({ snapshot: { ...current, ...change } });
    if (reg === Reg.Measured && data.length >= 12) {
      const voltage = readFloat(data, 0);
      const { current: amps, power } = quiet(readFloat(data, 4), readFloat(data, 8));
      patch({ voltage, current: amps, power });
      if (!this.state.panelMode) this.emitSample(voltage, amps, power);
    } else if (data.length === 4) {
      const value = readFloat(data);
      if (reg === Reg.InputVoltage) patch({ inputVoltage: value });
      else if (reg === Reg.Temperature) patch({ temperature: value });
      else if (reg === Reg.AmpHours) patch({ ampHours: value });
      else if (reg === Reg.WattHours) patch({ wattHours: value });
      else if (reg === Reg.MaxVoltage) patch({ maxVoltage: value });
      else if (reg === Reg.MaxCurrent) patch({ maxCurrent: value });
    } else if (data.length === 1) {
      if (reg === Reg.Output) patch({ output: data[0] !== 0 });
      else if (reg === Reg.Protection) patch({ protection: toProtection(data[0]!) });
      else if (reg === Reg.Mode) patch({ mode: data[0] === 0 ? 'CC' : 'CV' });
    }
  }

  private schedulePoll(): void {
    this.stopPolling();
    this.pollTimer = setTimeout(async () => {
      try {
        await this.refresh();
      } catch (error) {
        if (this.state.status === 'connected') {
          this.lost(error instanceof Error ? error.message : String(error));
          await this.transport.close().catch(() => undefined);
        }
        return;
      }
      if (this.state.status === 'connected') this.schedulePoll();
    }, this.state.panelMode ? this.panelPollMs : this.pollMs);
  }

  private assertStillConnecting(): void {
    if (this.state.status !== 'connecting') throw new Error(this.state.lostReason ?? 'Connection lost');
  }

  private async release(): Promise<void> {
    this.stopPolling();
    if (this.state.status !== 'disconnected') {
      await this.enqueue(() => this.send(sessionFrame(false))).catch(() => undefined);
    }
    this.update({ status: 'disconnected' });
    await this.transport.close().catch(() => undefined);
  }

  private lost(reason: string): void {
    if (this.state.status === 'disconnected') return;
    this.stopPolling();
    this.update({ status: 'disconnected', lostReason: reason });
  }

  private stopPolling(): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private update(change: Partial<DeviceState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.stateListeners) listener(this.state);
  }
}
