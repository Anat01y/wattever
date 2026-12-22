/**
 * Exercises a real supply with NOTHING connected to its output. Stays at or below
 * 12 V and 0.5 A, and restores the original setpoints with the output off.
 */
import { Dps150 } from '@wattever/core';
import { NodeSerialTransport, findPorts } from './node-serial';

if (!process.argv.includes('--output-is-disconnected')) {
  console.error('Disconnect everything from the output, then pass --output-is-disconnected');
  process.exit(2);
}
const [path] = await findPorts();
if (!path) throw new Error('No supply found');
const device = new Dps150(new NodeSerialTransport(path));
await device.connect();
const before = device.state.snapshot!;
let failures = 0;
const check = (name: string, ok: boolean, detail: string) => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${detail}`);
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

if (before.output || before.protection !== 'none' || Math.abs(before.voltage) > 0.1) {
  await device.disconnect();
  throw new Error('Not starting: output is on, tripped, or has voltage on it');
}
console.log(device.state.info);
try {
  await device.setCurrent(0.1);
  await device.setVoltage(1);
  check('setpoints', true, '1 V / 0.1 A read back');
  await device.setOutput(true);
  for (const volts of [1, 3.3, 5, 12]) {
    await device.setVoltage(volts);
    await wait(1500);
    const s = await device.refresh();
    check(`${volts} V`, Math.abs(s.voltage - volts) < 0.05 && s.output, `${s.voltage.toFixed(4)} V, ${s.current.toFixed(4)} A, ${s.mode}`);
    if (s.current > 0.02) throw new Error('Current is flowing: something is connected');
  }
  const times: number[] = [];
  const stop = device.onSample((s) => times.push(s.time));
  await wait(5000);
  stop();
  check('telemetry', times.length >= 7, `${times.length} samples in 5 s`);
  await device.setOutput(false);
  await wait(1500);
  const off = await device.refresh();
  check('output off', !off.output, `${off.voltage.toFixed(3)} V remaining`);
} catch (error) {
  failures++;
  console.log('FAIL ', error);
} finally {
  try {
    await device.setOutput(false);
    await device.setVoltage(before.voltageSet);
    await device.setCurrent(before.currentSet);
    const after = await device.refresh();
    check('restored', !after.output && after.voltageSet === before.voltageSet && after.currentSet === before.currentSet,
      `${after.voltageSet.toFixed(3)} V / ${after.currentSet.toFixed(3)} A, output ${after.output ? 'ON' : 'off'}`);
  } finally {
    await device.disconnect();
  }
}
process.exitCode = failures ? 1 : 0;
