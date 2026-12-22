import { describe, expect, it } from 'vitest';
import { Cmd, DEVICE, FrameParser, decodeSnapshot, encodeFrame, encodeHost, float32, sessionFrame } from '../src';

// Captured from a DPS-150P, HW V1.0, FW V1.6, output off.
const CAPTURE = Uint8Array.from(
  ('c4999d41736f8640fdffff3e0000000023edeb3200000000faebdb41' + '0000a0400000803f'.repeat(6) +
    '0000f0413333a340000016430000a0429a9999400a01016e201432c04bbb30000001012a009c413333a340' +
    '0000f0413333a340000019430000c6420000f041').match(/../g)!.map((h) => parseInt(h, 16)),
);

describe('protocol', () => {
  it('encodes the known session frames', () => {
    expect([...sessionFrame(true)]).toEqual([0xf1, 0xc1, 0, 1, 1, 2]);
    expect([...sessionFrame(false)]).toEqual([0xf1, 0xc1, 0, 1, 0, 1]);
  });

  it('refuses the firmware-update command', () => {
    expect(() => encodeHost(0xc0 as Cmd, 0, Uint8Array.of(1))).toThrow(/Refusing/);
  });

  it('decodes a snapshot captured from hardware', () => {
    expect(CAPTURE.length).toBe(139);
    const s = decodeSnapshot(CAPTURE);
    expect(s.inputVoltage).toBeCloseTo(19.7, 2);
    expect(s.voltageSet).toBeCloseTo(4.201, 3);
    expect(s.currentSet).toBeCloseTo(0.5, 3);
    expect(s.presets).toHaveLength(6);
    expect(s.presets[5]).toEqual({ voltage: 5, current: 1 });
    expect(s.protections.lvp).toBeCloseTo(4.8, 3);
    expect(s).toMatchObject({ brightness: 10, volume: 1, metering: true, output: false, protection: 'none', mode: 'CV' });
    expect(s.maxVoltage).toBeCloseTo(19.5, 2);
    expect(s.maxCurrent).toBeCloseTo(5.1, 3);
  });

  it('reassembles frames one byte at a time', () => {
    const parser = new FrameParser();
    const bytes = encodeFrame(DEVICE, Cmd.Read, 0xff, CAPTURE);
    const frames = [...bytes].flatMap((b) => parser.push(Uint8Array.of(b)));
    expect(frames).toHaveLength(1);
    expect(frames[0]!.data).toEqual(CAPTURE);
  });

  it('recovers after noise and a bad checksum', () => {
    const good = encodeFrame(DEVICE, Cmd.Read, 0xc0, float32(12));
    const bad = good.slice();
    bad[bad.length - 1]! ^= 0xff;
    expect(new FrameParser().push(Uint8Array.of(1, 0xf0, 2, ...bad, ...good))).toHaveLength(1);
  });
});
