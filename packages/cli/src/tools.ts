import { z } from 'zod';
import type { Bench } from './bench';

export const INSTRUCTIONS = `Controls a real FNIRSI DPS-150 bench power supply. Mistakes can destroy whatever is wired to it.
- Start with status. It connects by itself and says what is set, measured and allowed.
- Set volts and a tight current limit before switching on. If you do not know what the connected device needs, ask the person.
- Every change answers with fresh readings, so there is no need to call status after it.
- Units are volts, amps, watts and seconds. The DPS-150P measures microamps; one reading arrives about every 0.6 s.
- Give the person the monitor_url from status: they can watch the live graph there and switch the output off.
- To charge a battery use charge_battery, nothing else.
- Switch the output off when you are done. The supply keeps it on otherwise.`;

const agreed = {
  source_connected_ok: z.boolean().optional().describe('The person confirmed that a battery or another source on the output is intended. Not for charging: use charge_battery'),
  person_agreed: z.boolean().optional().describe('The person switched the output off and has now said it may go on again'),
};
const volts = z.number().min(0).max(30);
const amps = z.number().min(0).max(5.1);
const quantity = z.enum(['voltage', 'current']);

interface Tool { description: string; input: z.ZodObject; readOnly?: boolean; call: (bench: Bench, args: any) => Promise<object> }

export const TOOLS: Record<string, Tool> = {
  status: {
    description: 'Settings, live readings, trips, running program, limits and the page where the person can watch.',
    input: z.object({}), readOnly: true, call: (bench) => bench.status(),
  },
  set: {
    description: 'Set the voltage, the current limit or both. Takes effect at once if the output is on. Does not switch the output.',
    input: z.object({ volts: volts.optional(), amps: amps.optional().describe('Current limit') }), call: (bench, args) => bench.set(args),
  },
  output: {
    description: 'Switch the output on or off. Off also stops a running program.',
    input: z.object({ on: z.boolean(), clear_trip: z.boolean().optional().describe('Clear a tripped protection and switch on. Only after finding the cause'), ...agreed }),
    call: (bench, args) => bench.output(args),
  },
  measure: {
    description: 'Measure for some seconds, or look back over the last seconds: min, average and max of volts, amps and watts, plus charge and energy. Use a longer time for a device whose current changes, such as one that sleeps and wakes.',
    input: z.object({
      seconds: z.number().min(1).max(50).optional().describe('Measure from now for this long. Default 3. For longer times, come back later with last_seconds'),
      last_seconds: z.number().min(1).max(50_000).optional().describe('Look back instead of waiting'),
      points: z.number().int().min(0).max(500).optional().describe('Also return up to this many readings'),
    }),
    readOnly: true, call: (bench, args) => bench.measure(args),
  },
  run_program: {
    description: 'Run timed steps: hold, ramp or sweep, with stop conditions checked at every reading. Ends with the output off. Needs a step {"kind":"output","on":true} unless the output is already on. Example, an I-V curve: steps [{"kind":"set","voltage":0,"current":0.05,"seconds":0},{"kind":"output","on":true},{"kind":"sweep","quantity":"voltage","from":0,"to":3,"step":0.1,"dwellSeconds":1.5}], stop {"currentAbove":0.04}.',
    input: z.object({
      name: z.string().max(60).optional().describe('Shown to the person'),
      steps: z.array(z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('set'), voltage: volts, current: amps, seconds: z.number().min(0).describe('How long to hold') }),
        z.object({ kind: z.literal('ramp'), quantity, from: z.number(), to: z.number(), seconds: z.number().min(0.5) }),
        z.object({ kind: z.literal('sweep'), quantity, from: z.number(), to: z.number(), step: z.number().positive(), dwellSeconds: z.number().min(0.5) }),
        z.object({ kind: z.literal('output'), on: z.boolean() }),
      ])).min(1),
      repeat: z.number().int().min(1).max(10_000).optional(),
      stop: z.strictObject({
        currentAbove: z.number().optional(), currentBelow: z.number().optional(), voltageAbove: z.number().optional(),
        temperatureAbove: z.number().optional().describe('Of the supply, not the load'), ampHours: z.number().optional(), seconds: z.number().optional(),
      }).optional().describe('Any one of these ends the program with the output off'),
      wait_seconds: z.number().min(0).max(50).optional().describe('Answer after this long even if it still runs. Default 30'),
      ...agreed,
    }),
    call: (bench, args) => bench.run(args),
  },
  protect: {
    description: 'Set the limits at which the supply itself cuts the output: over-voltage, over-current, over-power, over-temperature, low input voltage.',
    input: z.object({ ovp: volts.optional(), ocp: amps.optional(), opp: z.number().min(0).max(150).optional(), otp: z.number().min(0).max(99).optional(), lvp: volts.optional() }),
    call: (bench, args) => bench.protect(args),
  },
  charge_battery: {
    description: 'Charge a battery with the right voltage, cutoff, time and capacity limits. This is the only correct way to charge: never do it with set, output or run_program. It only asks: charging starts when the person approves the plan on the monitor page, so give them the monitor_url. Take type, cells and capacity from the label or the person, never guess them.',
    input: z.object({
      chemistry: z.enum(['li-ion', 'li-ion-hv', 'lifepo4', 'lead-acid', 'nimh']).describe('li-ion: 4.20 V per cell, also LiPo. li-ion-hv: 4.35 V, only if the label says so'),
      cells: z.number().int().min(1).describe('Cells in series: a 2S2P pack has 2'),
      capacity_ah: z.number().min(0.05).max(500).describe('Whole pack, in Ah'),
      amps: amps.optional().describe('Default: a gentle current for this type. Above 1C only if the datasheet allows it'),
      wait_seconds: z.number().min(0).max(50).optional().describe('How long to wait for the answer. Default 45'),
    }),
    call: (bench, args) => bench.charge(args),
  },
  release: {
    description: 'Free the USB port so that another program can use the supply. Only needed when the person asks.',
    input: z.object({}), call: (bench) => bench.release(),
  },
};
