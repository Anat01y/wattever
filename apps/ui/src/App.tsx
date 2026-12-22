import { useEffect, useState } from 'react';
import { LIMITS, type Protections, type Snapshot } from '@wattever/core';
import { AutomatePanel } from './AutomatePanel';
import { BatteryPanel } from './BatteryPanel';
import { Dialog, NumberField } from './controls';
import { Graph } from './Graph';
import { SharePanel } from './SharePanel';
import { isDesktopApp } from './platform';
import { isRemote } from './transports/remote';
import { HistoryPanel, exportRecording } from './HistoryPanel';
import {
  clearGraph, closeDialog, connectRemote, connectSimulator, connectUsb, disconnect, dismissError, dismissNotice, live, requestDisconnect, run,
  setSimulatedLoad, startRecording, stopRecording, toggleOutput, usbSupport, useApp,
} from './store';

const TRIPS: Record<string, string> = {
  OVP: 'Over-voltage', OCP: 'Over-current', OPP: 'Over-power', OTP: 'Over-temperature',
  LVP: 'Low input voltage', REP: 'Reverse polarity', unknown: 'Unknown fault',
};
const PROTECTION_FIELDS: { name: keyof Protections; label: string; unit: string; step: number }[] = [
  { name: 'ovp', label: 'Over-voltage', unit: 'V', step: 0.1 },
  { name: 'ocp', label: 'Over-current', unit: 'A', step: 0.1 },
  { name: 'opp', label: 'Over-power', unit: 'W', step: 1 },
  { name: 'otp', label: 'Over-temperature', unit: '°C', step: 1 },
  { name: 'lvp', label: 'Low input voltage', unit: 'V', step: 0.1 },
];
type Tab = 'control' | 'automate' | 'battery' | 'settings' | 'history';

/** Programs and charging need a host that stays awake, so a phone remote does not offer them. */
const TABS: Tab[] = isRemote ? ['control', 'settings', 'history'] : ['control', 'automate', 'battery', 'settings', 'history'];

export function App() {
  const app = useApp();
  const [tab, setTab] = useState<Tab>('control');
  const { status, snapshot, info, lostReason } = app.device;
  const connected = status === 'connected' && snapshot !== null;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || app.dialog) return;
      if (target.matches('input, select, textarea')) return;
      if (!connected) return;
      if (event.key === 'o') void toggleOutput();
      else if (event.key === 'r') app.recordingSince ? void stopRecording() : startRecording();
      else if (event.key === 'v' || event.key === 'i') document.getElementById(event.key === 'v' ? 'set-voltage' : 'set-current')?.focus();
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div className="app">
      <header>
        <h1>WattEver</h1>
        <nav aria-label="Sections">
          {TABS.map((name) => (
            <button key={name} aria-current={tab === name ? 'page' : undefined} onClick={() => setTab(name)}>
              {{ control: 'Control', automate: 'Automate', battery: 'Battery', settings: 'Settings', history: 'Recordings' }[name]}
            </button>
          ))}
        </nav>
        {connected && (
          <div className="connection">
            <span>{app.simulated ? 'Simulator' : `${info?.model} · firmware ${info?.firmware}`}</span>
            <button onClick={requestDisconnect}>Disconnect</button>
          </div>
        )}
      </header>

      {app.error && <div className="banner" role="alert"><p>{app.error}</p><button onClick={dismissError}>Dismiss</button></div>}
      {app.notice && <div className="banner" role="status"><p>{app.notice}</p><button onClick={dismissNotice}>Dismiss</button></div>}
      {lostReason && status === 'disconnected' && (
        <div className="banner danger" role="alert">
          <p><strong>Connection lost.</strong> {lostReason}. {snapshot?.output ? 'The output was on and may still be on. Check the supply.' : 'The output was off.'}</p>
        </div>
      )}

      <main>
        {tab === 'history' ? <HistoryPanel />
          : tab === 'automate' ? <AutomatePanel />
          : tab === 'battery' ? <BatteryPanel />
          : !connected ? isRemote ? <Pair connecting={status === 'connecting'} /> : <Welcome connecting={status === 'connecting'} />
          : tab === 'settings' ? <Settings s={snapshot} />
          : <Control s={snapshot} />}
      </main>

      {app.dialog?.kind === 'trip' && (
        <Dialog title={`${TRIPS[app.dialog.protection]} protection tripped`} onClose={closeDialog}>
          <p>The supply clears a trip and turns its output on with the same command. Fix the cause first: your load will be powered again.</p>
          <div className="actions">
            <button autoFocus onClick={closeDialog}>Keep output off</button>
            <button className="danger" onClick={() => { closeDialog(); void run((d) => d.setOutput(true, { clearTrip: true })); }}>Clear and turn on</button>
          </div>
        </Dialog>
      )}
      {app.dialog?.kind === 'disconnect' && (
        <Dialog title="The output is on" onClose={closeDialog}>
          <p>The supply keeps its output on after you disconnect.</p>
          <div className="actions">
            <button onClick={closeDialog}>Cancel</button>
            <button onClick={() => void disconnect(false)}>Leave it on</button>
            <button className="primary" autoFocus onClick={() => void disconnect(true)}>Turn off and disconnect</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function Pair({ connecting }: { connecting: boolean }) {
  const [code, setCode] = useState(() => (/^#\d{6}$/.test(location.hash) ? location.hash.slice(1) : ''));
  return (
    <form className="welcome" onSubmit={(e) => { e.preventDefault(); void connectRemote(code); }}>
      <h2>Control your supply from here</h2>
      <p>Enter the 6-digit code shown in WattEver on your computer.</p>
      <input className="pairing" aria-label="Pairing code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
      <button className="primary" disabled={connecting || code.length !== 6}>{connecting ? 'Connecting…' : 'Connect'}</button>
      <p className="note">Leaving this page does not change the output. Your computer stays in charge of the supply.</p>
    </form>
  );
}

function Welcome({ connecting }: { connecting: boolean }) {
  return (
    <div className="welcome">
      <h2>Your bench supply, on a bigger screen</h2>
      <p>Set, graph and log a DPS-150 or DPS-150P. Connecting never changes its output.</p>
      <div className="actions">
        <button className="primary" disabled={connecting || !usbSupport} onClick={() => void connectUsb()}>
          {connecting ? 'Connecting…' : 'Connect over USB'}
        </button>
        <button disabled={connecting} onClick={() => void connectSimulator()}>Try the simulator</button>
      </div>
      {!usbSupport && <p className="note">This browser can’t reach USB devices. Use Chrome, Edge or Firefox on a computer, or try the simulator here.</p>}
      <p className="note">Use the micro-USB data port; the USB-C port only supplies power. The front panel locks while connected; you can change that in Settings.</p>
      <p className="note">Unofficial, open-source software. Not affiliated with FNIRSI.</p>
    </div>
  );
}

function Readout({ kind, value, unit, digits }: { kind: string; value: number; unit: string; digits: number }) {
  return <div className={`readout ${kind}`}><output>{value.toFixed(digits)}</output><span>{unit}</span></div>;
}

function Control({ s }: { s: Snapshot }) {
  const app = useApp();
  const tripped = s.protection !== 'none';
  return (
    <div className="control">
      <section className="readouts" aria-label="Readings">
        <Readout kind="voltage" value={s.voltage} unit="V" digits={3} />
        <Readout kind="current" value={s.current} unit="A" digits={3} />
        <Readout kind="power" value={s.power} unit="W" digits={2} />
      </section>

      <aside>
        <button className={`power-switch ${s.output ? 'on' : ''}`} aria-pressed={s.output} onClick={() => void toggleOutput()}>
          <strong>{s.output ? 'Output on' : 'Output off'}</strong>
          <span>{tripped ? `${TRIPS[s.protection]} tripped` : s.output ? (s.mode === 'CC' ? 'Constant current' : 'Constant voltage') : 'Press to turn on'}</span>
        </button>
        <NumberField inputId="set-voltage" label="Voltage" unit="V" value={s.voltageSet} min={LIMITS.voltage[0]} max={LIMITS.voltage[1]} step={0.1} digits={3} onCommit={(v) => run((d) => d.setVoltage(v))} />
        {s.voltageSet > s.maxVoltage && <p className="hint">Your input only allows about {s.maxVoltage.toFixed(1)} V.</p>}
        <NumberField inputId="set-current" label="Current limit" unit="A" value={s.currentSet} min={LIMITS.current[0]} max={LIMITS.current[1]} step={0.1} digits={3} onCommit={(v) => run((d) => d.setCurrent(v))} />
        <div className="presets" role="group" aria-label="Presets">
          {s.presets.map((p, i) => (
            <button key={i} onClick={() => void run(async (d) => {
              // Reduce whichever value is falling first, so the load never sees both high.
              if (p.voltage < s.voltageSet) { await d.setVoltage(p.voltage); await d.setCurrent(p.current); }
              else { await d.setCurrent(p.current); await d.setVoltage(p.voltage); }
            })}>
              <strong>M{i + 1}</strong><span>{p.voltage.toFixed(2)} V</span><span>{p.current.toFixed(2)} A</span>
            </button>
          ))}
        </div>
        <dl>
          <div><dt>Input</dt><dd>{s.inputVoltage.toFixed(2)} V</dd></div>
          <div><dt>Temperature</dt><dd>{s.temperature.toFixed(1)} °C</dd></div>
          <div><dt>Charge</dt><dd>{(s.ampHours * 1000).toFixed(2)} mAh</dd></div>
          <div><dt>Energy</dt><dd>{s.wattHours.toFixed(4)} Wh</dd></div>
        </dl>
        {app.simulated && <SimulatedLoadPicker />}
      </aside>

      <div className="graph-area">
        <Graph recording={live} tick={app.tick} isLive />
        <div className="toolbar">
          <button className={app.recordingSince ? 'danger' : 'primary'} onClick={() => (app.recordingSince ? void stopRecording() : startRecording())}>
            {app.recordingSince ? 'Stop and save' : 'Record'}
          </button>
          <button onClick={() => exportRecording('wattever-live', live, 'csv')}>Export CSV</button>
          <button onClick={clearGraph}>Clear graph</button>
          <span className="shortcuts">Keys: O output, V voltage, I current, R record</span>
        </div>
      </div>
    </div>
  );
}

function SimulatedLoadPicker() {
  const [ohms, setOhms] = useState(10);
  return (
    <label className="load">Simulated load: {ohms} Ω
      <input type="range" min={1} max={100} value={ohms} onChange={(e) => {
        const value = Number(e.target.value);
        setOhms(value);
        setSimulatedLoad({ kind: 'resistor', ohms: value });
      }} />
    </label>
  );
}

function Settings({ s }: { s: Snapshot }) {
  const { panelMode } = useApp().device;
  return (
    <div className="settings">
      <section>
        <h2>Protections</h2>
        {PROTECTION_FIELDS.map((f) => (
          <NumberField key={f.name} label={f.label} unit={f.unit} step={f.step} value={s.protections[f.name]}
            min={LIMITS[f.name][0]} max={LIMITS[f.name][1]} onCommit={(v) => run((d) => d.setProtection(f.name, v))} />
        ))}
      </section>
      <section>
        <h2>Presets</h2>
        {s.presets.map((p, i) => (
          <div className="pair" key={i}>
            <NumberField label={`M${i + 1} voltage`} unit="V" step={0.1} value={p.voltage} min={0} max={LIMITS.voltage[1]} onCommit={(voltage) => run((d) => d.setPreset(i, { ...p, voltage }))} />
            <NumberField label={`M${i + 1} current`} unit="A" step={0.1} value={p.current} min={0} max={LIMITS.current[1]} onCommit={(current) => run((d) => d.setPreset(i, { ...p, current }))} />
          </div>
        ))}
      </section>
      <section>
        <h2>Supply</h2>
        <NumberField label="Brightness" unit="" digits={0} step={1} value={s.brightness} min={0} max={10} onCommit={(v) => run((d) => d.setBrightness(Math.round(v)))} />
        <NumberField label="Volume" unit="" digits={0} step={1} value={s.volume} min={0} max={10} onCommit={(v) => run((d) => d.setVolume(Math.round(v)))} />
        <label className="check"><input type="checkbox" checked={s.metering} onChange={(e) => { const on = e.target.checked; void run((d) => d.setMetering(on)); }} /> Count charge and energy</label>
        {!isRemote && (
          <label className="check"><input type="checkbox" checked={panelMode} onChange={(e) => { const on = e.target.checked; void run((d) => d.setPanelMode(on)); }} /> Keep the front panel usable (a reading every 2 s)</label>
        )}
      </section>
      {isDesktopApp && <SharePanel />}
    </div>
  );
}
