export const HOST = 0xf1;
export const DEVICE = 0xf0;

export const Cmd = { Read: 0xa1, Write: 0xb1, Session: 0xc1 } as const;
export type Cmd = (typeof Cmd)[keyof typeof Cmd];

export const Reg = {
  InputVoltage: 0xc0,
  VoltageSet: 0xc1,
  CurrentSet: 0xc2,
  Measured: 0xc3,
  Temperature: 0xc4,
  Preset1Voltage: 0xc5,
  Ovp: 0xd1,
  Ocp: 0xd2,
  Opp: 0xd3,
  Otp: 0xd4,
  Lvp: 0xd5,
  Brightness: 0xd6,
  Volume: 0xd7,
  Metering: 0xd8,
  AmpHours: 0xd9,
  WattHours: 0xda,
  Output: 0xdb,
  Protection: 0xdc,
  Mode: 0xdd,
  Model: 0xde,
  Hardware: 0xdf,
  Firmware: 0xe0,
  MaxVoltage: 0xe2,
  MaxCurrent: 0xe3,
  All: 0xff,
} as const;

export const PRESET_COUNT = 6;
export const SNAPSHOT_LENGTH = 139;

export const PROTECTIONS = ['none', 'OVP', 'OCP', 'OPP', 'OTP', 'LVP', 'REP'] as const;
export type Protection = (typeof PROTECTIONS)[number] | 'unknown';
export type Mode = 'CC' | 'CV';

export interface Frame {
  cmd: number;
  reg: number;
  data: Uint8Array;
}

export interface Preset {
  voltage: number;
  current: number;
}

export interface Protections {
  ovp: number;
  ocp: number;
  opp: number;
  otp: number;
  lvp: number;
}

export interface Snapshot {
  inputVoltage: number;
  voltageSet: number;
  currentSet: number;
  voltage: number;
  current: number;
  power: number;
  temperature: number;
  presets: Preset[];
  protections: Protections;
  brightness: number;
  volume: number;
  metering: boolean;
  ampHours: number;
  wattHours: number;
  output: boolean;
  protection: Protection;
  mode: Mode;
  maxVoltage: number;
  maxCurrent: number;
}

function checksum(reg: number, data: Uint8Array): number {
  let sum = reg + data.length;
  for (const b of data) sum += b;
  return sum & 0xff;
}

export function encodeFrame(start: number, cmd: number, reg: number, data: Uint8Array): Uint8Array {
  if (data.length > 255) throw new RangeError('Frame data is too long');
  return Uint8Array.of(start, cmd, reg, data.length, ...data, checksum(reg, data));
}

/** Host frames are limited to known commands. 0xC0 would enter firmware-update mode. */
export function encodeHost(cmd: Cmd, reg: number, data: Uint8Array): Uint8Array {
  if (cmd !== Cmd.Read && cmd !== Cmd.Write && cmd !== Cmd.Session) {
    throw new Error(`Refusing to send unknown command 0x${Number(cmd).toString(16)}`);
  }
  return encodeFrame(HOST, cmd, reg, data);
}

export const readFrame = (reg: number) => encodeHost(Cmd.Read, reg, Uint8Array.of(0));
export const writeFrame = (reg: number, data: Uint8Array) => encodeHost(Cmd.Write, reg, data);
export const sessionFrame = (open: boolean) => encodeHost(Cmd.Session, 0, Uint8Array.of(open ? 1 : 0));

export function float32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setFloat32(0, value, true);
  return out;
}

export function readFloat(data: Uint8Array, offset = 0): number {
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getFloat32(offset, true);
}

export function readText(data: Uint8Array): string {
  return String.fromCharCode(...data).replace(/\0+$/, '').trim();
}

export function toProtection(code: number): Protection {
  return PROTECTIONS[code] ?? 'unknown';
}

/** Reassembles frames from arbitrary chunks and resynchronises after corruption. */
export class FrameParser {
  private buffer = new Uint8Array(0);

  constructor(private readonly start: number = DEVICE) {}

  push(chunk: Uint8Array): Frame[] {
    const joined = new Uint8Array(this.buffer.length + chunk.length);
    joined.set(this.buffer);
    joined.set(chunk, this.buffer.length);

    const frames: Frame[] = [];
    let i = 0;
    while (i < joined.length) {
      if (joined[i] !== this.start) {
        i++;
        continue;
      }
      if (i + 2 > joined.length) break;
      const cmd = joined[i + 1]!;
      if (cmd !== Cmd.Read && cmd !== Cmd.Write && cmd !== Cmd.Session) {
        i++;
        continue;
      }
      if (i + 4 > joined.length) break;
      const length = joined[i + 3]!;
      const end = i + 5 + length;
      if (end > joined.length) break;
      const reg = joined[i + 2]!;
      const data = joined.slice(i + 4, end - 1);
      if (checksum(reg, data) !== joined[end - 1]) {
        i++;
        continue;
      }
      frames.push({ cmd, reg, data });
      i = end;
    }
    this.buffer = joined.slice(i);
    return frames;
  }

  reset(): void {
    this.buffer = new Uint8Array(0);
  }
}

export function encodeSnapshot(s: Snapshot): Uint8Array {
  const out = new Uint8Array(SNAPSHOT_LENGTH);
  const view = new DataView(out.buffer);
  const { ovp, ocp, opp, otp, lvp } = s.protections;
  [
    s.inputVoltage, s.voltageSet, s.currentSet, s.voltage, s.current, s.power, s.temperature,
    ...s.presets.flatMap((p) => [p.voltage, p.current]), ovp, ocp, opp, otp, lvp,
  ].forEach((value, i) => view.setFloat32(i * 4, value, true));
  out.set([s.brightness, s.volume, s.metering ? 1 : 0], 96);
  view.setFloat32(99, s.ampHours, true);
  view.setFloat32(103, s.wattHours, true);
  const code = (PROTECTIONS as readonly string[]).indexOf(s.protection);
  out.set([s.output ? 1 : 0, code < 0 ? 255 : code, s.mode === 'CC' ? 0 : 1, 1], 107);
  view.setFloat32(111, s.maxVoltage, true);
  view.setFloat32(115, s.maxCurrent, true);
  return out;
}

export function decodeSnapshot(data: Uint8Array): Snapshot {
  if (data.length < 119) throw new Error(`Snapshot is too short: ${data.length} bytes`);
  const f = (index: number) => readFloat(data, index * 4);
  return {
    inputVoltage: f(0),
    voltageSet: f(1),
    currentSet: f(2),
    voltage: f(3),
    current: f(4),
    power: f(5),
    temperature: f(6),
    presets: Array.from({ length: PRESET_COUNT }, (_, i) => ({
      voltage: f(7 + i * 2),
      current: f(8 + i * 2),
    })),
    protections: { ovp: f(19), ocp: f(20), opp: f(21), otp: f(22), lvp: f(23) },
    brightness: data[96]!,
    volume: data[97]!,
    metering: data[98] !== 0,
    ampHours: readFloat(data, 99),
    wattHours: readFloat(data, 103),
    output: data[107] !== 0,
    protection: toProtection(data[108]!),
    mode: data[109] === 0 ? 'CC' : 'CV',
    maxVoltage: readFloat(data, 111),
    maxCurrent: readFloat(data, 115),
  };
}
