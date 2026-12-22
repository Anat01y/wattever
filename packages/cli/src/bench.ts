import {
  Dps150, Recording, STOP_LABELS, TripLatchedError, parseProgram, runProgram,
  type Program, type Progress, type Protections, type Snapshot, type Transport,
} from '@wattever/core';

export interface BenchOptions {
  openTransport: () => Promise<Transport>;
  maxVolts: number;
  maxAmps: number;
  /** Told about everything the agent does, for the person watching. */
  onAction?: (text: string) => void;
}

/** The output reads near 0 V when off. More than this means something else supplies the voltage. */
const FOREIGN_VOLTS = 0.3;
const IDLE_MS = 10 * 60_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const round = (value: number, digits: number) => +value.toFixed(digits);

interface Job { program: Program; abort: AbortController; progress: Progress | null; result: string | null; done: Promise<void> }

/** One supply on the bench, used by an agent while a person may watch and step in. */
export class Bench {
  device: Dps150 | null = null;
  /** Everything measured since connecting. */
  private log = new Recording(100_000);
  private job: Job | null = null;
  private opening: Promise<Dps150> | null = null;
  private lastUse = Date.now();
  /** Set when the person switched the output off, so the agent does not switch it straight back on. */
  private stoppedByPerson = false;
  /** True while the output is on because of the agent. */
  private agentOn = false;

  constructor(readonly options: BenchOptions) {}

  connected(): Dps150 | null {
    return this.device?.state.status === 'connected' ? this.device : null;
  }

  /** Connects on first use, so an agent that never needs the supply never takes its USB port. */
  open(): Promise<Dps150> {
    this.lastUse = Date.now();
    const ready = this.connected();
    if (ready) return Promise.resolve(ready);
    this.opening ??= this.connect().finally(() => { this.opening = null; });
    return this.opening;
  }

  private async connect(): Promise<Dps150> {
    const device = new Dps150(await this.options.openTransport());
    device.guard = { voltage: this.options.maxVolts, current: this.options.maxAmps };
    this.log = new Recording(100_000);
    this.agentOn = false;
    device.onSample((sample) => this.log.add(sample));
    try {
      await device.connect();
    } catch (error) {
      const text = (error as Error).message;
      throw new Error(/busy|lock|denied|in use/i.test(text)
        ? `Another program is using the supply (${text}). It is probably WattEver in a browser tab or the desktop app: ask the person to press Disconnect there. They can watch on this program's own page instead.`
        : text);
    }
    this.device = device;
    return device;
  }

  personSwitched(on: boolean): void {
    this.stoppedByPerson = !on;
    this.agentOn = false;
  }

  isBusy = () => this.job !== null && this.job.result === null;
  stopJob = () => this.job?.abort.abort();

  /** Releases the port when nobody needs it. Never while the output is on. */
  async releaseIfIdle(watched: boolean): Promise<void> {
    const device = this.connected();
    if (!device || watched || this.isBusy() || device.state.snapshot?.output || Date.now() - this.lastUse < IDLE_MS) return;
    await device.disconnect();
  }

  /** The agent is gone. Nobody would notice a problem, so what it switched on goes off. */
  async close(keepOutput: boolean): Promise<void> {
    if (this.isBusy()) { this.stopJob(); await this.job!.done; }
    const device = this.connected();
    if (device) await device.disconnect({ outputOff: this.agentOn && !keepOutput && device.state.snapshot?.output === true });
  }

  async status() {
    const device = await this.open();
    const s = await device.refresh();
    return { supply: device.state.info!.model, ...this.describe(s), protections: rounded(s.protections), counted: { ampHours: round(s.ampHours, 6), wattHours: round(s.wattHours, 6) } };
  }

  private describe(s: Snapshot) {
    const { job } = this;
    const notes: string[] = [];
    if (s.protection !== 'none') notes.push(`${s.protection} protection has tripped. Find the cause before switching on again.`);
    if (!s.output && s.voltage > FOREIGN_VOLTS) notes.push(`The output is off but its terminals carry ${s.voltage.toFixed(3)} V. A battery or another source is probably connected, or a capacitor is still charged.`);
    if (s.output && s.mode === 'CC') notes.push('The current limit is reached, so the voltage is below its setting.');
    if (this.stoppedByPerson) notes.push('The person watching switched the output off. Ask them before switching it on again.');
    return {
      output: s.output ? 'on' : 'off',
      set: { volts: round(s.voltageSet, 3), amps: round(s.currentSet, 3) },
      measured: { volts: round(s.voltage, 4), amps: round(s.current, 7), watts: round(s.power, 7) },
      ...(s.output ? { mode: s.mode === 'CC' ? 'constant current' : 'constant voltage' } : {}),
      trip: s.protection === 'none' ? null : s.protection,
      max_output_volts: round(s.maxVoltage, 2),
      supply_celsius: round(s.temperature, 1),
      agent_limits: { volts: this.options.maxVolts, amps: this.options.maxAmps },
      ...(job ? { program: { name: job.program.name, state: job.result ?? 'running', ...(job.result ? {} : { step: (job.progress?.step ?? 0) + 1, of: job.program.steps.length, cycle: (job.progress?.cycle ?? 0) + 1, elapsed_seconds: round(job.progress?.elapsedSeconds ?? 0, 1) }) } } : {}),
      notes,
    };
  }

  async set({ volts, amps }: { volts?: number; amps?: number }) {
    if (volts === undefined && amps === undefined) throw new Error('Give volts, amps or both.');
    this.checkCaps(volts, amps);
    this.checkFree();
    const device = await this.open();
    this.act(`Set ${[volts !== undefined && `${volts} V`, amps !== undefined && `${amps} A limit`].filter(Boolean).join(', ')}`);
    if (volts !== undefined && amps !== undefined) await device.setBoth(volts, amps);
    else if (volts !== undefined) await device.setVoltage(volts);
    else await device.setCurrent(amps!);
    return this.settled(device);
  }

  async output({ on, clear_trip, source_connected_ok, person_agreed }: { on: boolean; clear_trip?: boolean; source_connected_ok?: boolean; person_agreed?: boolean }) {
    const device = await this.open();
    if (!on) {
      this.act('Output off');
      const running = this.isBusy() ? this.job : null;
      this.stopJob();
      await device.setOutput(false);
      await running?.done;
      this.agentOn = false;
      return this.settled(device);
    }
    this.checkFree();
    await this.checkMaySwitchOn(device, { source_connected_ok, person_agreed });
    this.act(`Output on${clear_trip ? ', clearing a trip' : ''}`);
    this.agentOn = true;
    try {
      await device.setOutput(true, { clearTrip: clear_trip });
    } catch (error) {
      if (error instanceof TripLatchedError) throw new Error(`${error.message} Find the cause first, then pass clear_trip: true.`);
      throw error;
    }
    return this.settled(device);
  }

  private async checkMaySwitchOn(device: Dps150, given: { source_connected_ok?: boolean; person_agreed?: boolean }): Promise<void> {
    if (this.stoppedByPerson && !given.person_agreed) throw new Error('The person watching switched the output off. Ask them why, and pass person_agreed: true only after they say yes.');
    const s = await device.refresh();
    if (!s.output && s.voltage > FOREIGN_VOLTS && !given.source_connected_ok) {
      throw new Error(`Not switched on: the output is off, yet its terminals carry ${s.voltage.toFixed(3)} V. A battery or another source is probably connected, and driving it can damage it or the supply. If a capacitor is discharging, wait and check status again. Otherwise ask the person what is connected, and pass source_connected_ok: true only if they confirm that this is intended.`);
    }
    this.stoppedByPerson = false;
  }

  async protect(values: Partial<Protections>) {
    const entries = Object.entries(values).filter(([, value]) => value !== undefined) as [keyof Protections, number][];
    if (!entries.length) throw new Error('Give at least one of ovp, ocp, opp, otp, lvp.');
    this.checkFree();
    const device = await this.open();
    this.act(`Protection ${entries.map(([name, value]) => `${name.toUpperCase()} ${value}`).join(', ')}`);
    for (const [name, value] of entries) await device.setProtection(name, value);
    return { protections: rounded(device.state.snapshot!.protections) };
  }

  async measure({ seconds = 3, last_seconds, points = 0 }: { seconds?: number; last_seconds?: number; points?: number }) {
    const device = await this.open();
    let from = Date.now() - (last_seconds ?? 0) * 1000;
    if (last_seconds === undefined) {
      from = Date.now();
      await sleep(seconds * 1000);
    }
    if (device.state.status !== 'connected') throw new Error(`${device.state.lostReason ?? 'Connection lost'}. The output may still be on.`);
    const part = this.log.slice(from, Infinity);
    if (!part.length) throw new Error('No readings in that time. The supply sends one about every 0.6 s.');
    const stats = (channel: 'voltage' | 'current' | 'power', digits: number) => {
      const { min, max, mean } = part.stats(channel)!;
      return { min: round(min, digits), average: round(mean, digits), max: round(max, digits) };
    };
    const every = points ? Math.max(1, Math.ceil(part.length / points)) : 0;
    return {
      readings: part.length,
      seconds: round((part.time.at(-1)! - part.time[0]!) / 1000, 1),
      volts: stats('voltage', 4), amps: stats('current', 7), watts: stats('power', 7),
      charge_mAh: round(part.ampHours * 1000, 6), energy_mWh: round(part.wattHours * 1000, 6),
      output: device.state.snapshot!.output ? 'on' : 'off',
      ...(every ? { samples: { columns: ['seconds', 'volts', 'amps'], rows: part.time.flatMap((time, i) => (i % every ? [] : [[round((time - part.time[0]!) / 1000, 1), round(part.voltage[i]!, 4), round(part.current[i]!, 7)]])) } } : {}),
      note: 'One reading about every 0.6 s, so shorter spikes can be missed.',
    };
  }

  async run({ wait_seconds = 30, source_connected_ok, person_agreed, ...input }: { wait_seconds?: number; source_connected_ok?: boolean; person_agreed?: boolean } & Record<string, unknown>) {
    const program = parseProgram(input);
    for (const step of program.steps) {
      if (step.kind === 'set') this.checkCaps(step.voltage, step.current);
      else if (step.kind !== 'output') for (const v of [step.from, step.to]) this.checkCaps(...(step.quantity === 'voltage' ? [v, undefined] : [undefined, v]) as [number?, number?]);
    }
    this.checkFree();
    const device = await this.open();
    if (program.steps.some((step) => step.kind === 'output' && step.on) || device.state.snapshot!.output) await this.checkMaySwitchOn(device, { source_connected_ok, person_agreed });
    this.checkFree(); // Another agent may have started one meanwhile.
    const limits = Object.entries(program.stop).map(([key, value]) => `${STOP_LABELS[key as keyof typeof STOP_LABELS].toLowerCase()} ${value}`);
    this.act(`Program "${program.name}" started: ${program.steps.length} steps${program.repeat > 1 ? `, ${program.repeat} times` : ''}${limits.length ? `, stops at ${limits.join(', ')}` : ''}`);
    const job: Job = { program, abort: new AbortController(), progress: null, result: null, done: Promise.resolve() };
    this.job = job;
    const from = Date.now();
    this.agentOn = true;
    job.done = runProgram(device, program, job.abort.signal, { onProgress: (p) => { job.progress = p; } })
      .then((o) => (o.reason === 'stopped' ? `stopped: ${o.detail}` : o.reason), (error: Error) => `failed: ${error.message}`)
      .then((result) => { job.result = result; this.agentOn = device.state.snapshot?.output ?? false; this.act(`Program "${program.name}" ${result}`); });
    await Promise.race([job.done, sleep(wait_seconds * 1000)]);
    const measured = this.log.slice(from, Infinity).length ? await this.measure({ last_seconds: (Date.now() - from) / 1000, points: 60 }) : null;
    return {
      program: job.result ?? 'still running: follow it with status, stop it with output on: false',
      measured,
      output: device.state.snapshot?.output ? 'on' : 'off',
    };
  }

  async release() {
    if (this.connected()?.state.snapshot?.output) throw new Error('The output is on and would stay on unwatched. Switch it off first.');
    if (this.isBusy()) throw new Error('A program is running. Switch the output off first.');
    await this.connected()?.disconnect();
    return { released: true, note: 'Other programs can use the supply now. The next tool call connects again.' };
  }

  private act(text: string): void { this.options.onAction?.(text); }

  private checkFree(): void {
    if (this.isBusy()) throw new Error(`The program "${this.job!.program.name}" is running. Wait for it, or stop it with output on: false.`);
  }

  private checkCaps(volts?: number, amps?: number): void {
    const { maxVolts, maxAmps } = this.options;
    if ((volts ?? 0) > maxVolts || (amps ?? 0) > maxAmps) {
      throw new Error(`Above the limit the person set for agents: ${maxVolts} V, ${maxAmps} A. Only they can raise it, with --max-volts and --max-amps where this tool is configured.`);
    }
  }

  /** Waits for a reading that already shows the change. */
  private async settled(device: Dps150) {
    await sleep(1300);
    return this.describe(await device.refresh());
  }
}

const rounded = (p: Protections) => Object.fromEntries(Object.entries(p).map(([name, value]) => [name, round(value, 2)]));
