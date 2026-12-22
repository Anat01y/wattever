/** Checks front-panel mode on a real supply with NOTHING connected. Uses 5 V and 0.1 A. */
import { Dps150 } from '@wattever/core';
import { NodeSerialTransport, findPorts } from './node-serial';

if (!process.argv.includes('--output-is-disconnected')) {
  console.error('Disconnect everything from the output, then pass --output-is-disconnected');
  process.exit(2);
}
const [path] = await findPorts();
if (!path) throw new Error('No supply found');
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const device = new Dps150(new NodeSerialTransport(path));
await device.connect();
const before = device.state.snapshot!;
if (before.output || before.protection !== 'none' || Math.abs(before.voltage) > 0.1) {
  await device.disconnect();
  throw new Error('Not starting: output is on, tripped, or has voltage on it');
}
let failures = 0;
const check = (name: string, ok: boolean, detail: string) => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${detail}`);
};
try {
  await device.setCurrent(0.1);
  await device.setVoltage(5);
  await device.setPanelMode(true);
  await device.setOutput(true);
  const samples: number[] = [];
  const stop = device.onSample((s) => samples.push(s.voltage));
  await wait(9000);
  stop();
  const s = device.state.snapshot!;
  check('output stays on between sessions', s.output && samples.slice(1).every((v) => Math.abs(v - 5) < 0.05), samples.map((v) => v.toFixed(3)).join(', '));
  check('reading rate', samples.length >= 3, `${samples.length} in 9 s`);
  await device.setVoltage(6);
  check('settings work in panel mode', Math.abs((await device.refresh()).voltageSet - 6) < 0.002, '6 V read back');
  await device.setPanelMode(false);
  const fast: number[] = [];
  const stopFast = device.onSample((x) => fast.push(x.voltage));
  await wait(3000);
  stopFast();
  check('fast readings return', fast.length >= 4, `${fast.length} in 3 s`);
} catch (error) {
  failures++;
  console.log('FAIL ', error);
} finally {
  try {
    await device.setOutput(false);
    await device.setVoltage(+before.voltageSet.toFixed(4));
    await device.setCurrent(+before.currentSet.toFixed(4));
    const after = await device.refresh();
    check('restored', !after.output, `${after.voltageSet.toFixed(3)} V / ${after.currentSet.toFixed(3)} A, output ${after.output ? 'ON' : 'off'}`);
  } finally {
    await device.disconnect();
  }
}
process.exitCode = failures ? 1 : 0;
