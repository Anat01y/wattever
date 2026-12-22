import { describe, expect, it } from 'vitest';
import { Recording, parseProgram, type Program } from '../src';

const recording = () => {
  const r = new Recording();
  for (let i = 0; i < 10; i++) r.add({ time: i * 1000, voltage: i, current: 1, power: i });
  return r;
};
const program: Program = {
  name: 'Sweep', repeat: 2, stop: { currentAbove: 1 },
  steps: [{ kind: 'output', on: true }, { kind: 'sweep', quantity: 'voltage', from: 1, to: 5, step: 1, dwellSeconds: 1 }],
};

describe('recording files', () => {
  it('round-trips an export and recomputes totals', () => {
    const r = recording();
    const { name, recording: copy } = Recording.parse(JSON.stringify({ name: 'Test', ...r.toJSON(), ampHours: 999 }));
    expect(name).toBe('Test');
    expect(copy.toCsv()).toBe(r.toCsv());
    expect(copy.ampHours).toBeCloseTo(r.ampHours, 9);
  });
  it.each(['nope', 'null', '[]', '{}', '{"time":[1,2],"voltage":[1],"current":[1,2],"power":[1,2]}',
    '{"time":[1,"2"],"voltage":[1,2],"current":[1,2],"power":[1,2]}', '{"time":[2,1],"voltage":[1,2],"current":[1,2],"power":[1,2]}',
    '{"time":[1,1e99],"voltage":[1,2],"current":[1,2],"power":[1,2]}'])('rejects %s', (text) => {
    expect(() => Recording.parse(text)).toThrow();
  });
  it('finds the nearest sample and slices with its own totals', () => {
    const r = recording();
    expect([r.indexAt(-5), r.indexAt(2400), r.indexAt(2600), r.indexAt(1e9), new Recording().indexAt(1)]).toEqual([0, 2, 3, 9, -1]);
    const part = r.slice(2000, 5000);
    expect(part.voltage).toEqual([2, 3, 4, 5]);
    expect(part.ampHours).toBeCloseTo(3 / 3600, 9);
  });
});

describe('program files', () => {
  it('round-trips and drops unknown fields', () => {
    expect(parseProgram(JSON.stringify({ ...program, extra: 1 }))).toEqual(program);
  });
  it.each([
    ['text', 'hello'], ['no steps', '{}'], ['an unknown step', { steps: [{ kind: 'explode' }] }],
    ['a missing number', { steps: [{ kind: 'set', voltage: 5, seconds: 1 }] }],
    ['too much voltage', { steps: [{ kind: 'set', voltage: 31, current: 1, seconds: 1 }] }],
    ['a misspelled stop condition', { ...program, stop: { curentAbove: 1 } }],
    ['a stop condition as text', { ...program, stop: { currentAbove: '1' } }],
  ])('rejects %s', (_name, input) => { expect(() => parseProgram(input)).toThrow(); });
});
