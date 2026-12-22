import { useEffect, useState, type CSSProperties } from 'react';
import { LIMITS, type Channel, type Guard, type Protections, type Snapshot } from '@wattever/core';
import { AutomatePanel } from './AutomatePanel';
import { BatteryPanel, ChargeRequest } from './BatteryPanel';
import { Dialog, Hideable, NumberField } from './controls';
import { Graph } from './Graph';
import { InfoPanel } from './InfoPanel';
import { getGuard, isBatteryNoteRead, keepPanel, markBatteryNoteRead, setGuard, setSound, soundOn } from './preferences';
import { LANGUAGES, N, languageChoice, rich, setLanguage, t, translateMessage, useLanguage } from './i18n';
import { answerPhone } from './sharing';
import { amps, charge, clock, elapsed, energy, reading, watts } from './format';
import { setTheme, useTheme, type Theme } from './theme';
import { SharePanel } from './SharePanel';
import { isDesktopApp } from './platform';
import { isAgentView, isRemote } from './transports/remote';
import { HistoryPanel, exportRecording } from './HistoryPanel';
import {
  applyGuard, clearGraph, closeDialog, connectRemote, connectSimulator, connectUsb, disconnect, dismissError, dismissLost, dismissNotice, getUnsaved, live, requestDisconnect, run,
  setKeepPanel, setSimulatedLoad, showError, startRecording, stopRecording, toggleOutput, turnOff, usbSupport, useApp,
} from './store';

const TRIPS: Record<string, string> = {
  OVP: N('Over-voltage'), OCP: N('Over-current'), OPP: N('Over-power'), OTP: N('Over-temperature'),
  LVP: N('Low input voltage'), REP: N('Reverse polarity'), unknown: N('Unknown fault'),
};
const PROTECTION_FIELDS: { name: keyof Protections; label: string; unit: string; step: number }[] = [
  { name: 'ovp', label: N('Over-voltage'), unit: 'V', step: 0.1 },
  { name: 'ocp', label: N('Over-current'), unit: 'A', step: 0.1 },
  { name: 'opp', label: N('Over-power'), unit: 'W', step: 1 },
  { name: 'otp', label: N('Over-temperature'), unit: '°C', step: 1 },
  { name: 'lvp', label: N('Low input voltage'), unit: 'V', step: 0.1 },
];
type Tab = 'control' | 'automate' | 'battery' | 'settings' | 'history' | 'info';
const TAB_NAMES: Record<Tab, string> = { control: N('Control'), automate: N('Automate'), battery: N('Battery'), settings: N('Settings'), history: N('Recordings'), info: N('Safety') };

/** Rough width of the tab names in letters, so a phone can size them to fit on one line. Greek and Cyrillic letters are a little wider, Chinese, Japanese and Korean ones much wider. */
const labelWidth = (text: string) => [...text].reduce((sum, letter) => sum + (/[\u3000-\u9fff\uac00-\ud7af]/.test(letter) ? 1.7 : /\p{M}/u.test(letter) ? 0 : /[\u0370-\u04ff]/.test(letter) ? 1.2 : 1), 0);

/** Programs and charging need a host that stays awake, so a phone remote does not offer them. */
const TABS: Tab[] = isRemote ? ['control', 'settings', 'history', 'info'] : ['control', 'automate', 'battery', 'settings', 'history', 'info'];

export function App() {
  const app = useApp();
  useLanguage();
  const [tab, setTab] = useState<Tab>('control');
  const { status, snapshot, info, lostReason } = app.device;
  const connected = status === 'connected' && snapshot !== null;
  const [bench, setBench] = useState(false);
  const [noteRead, setNoteRead] = useState(isBatteryNoteRead);
  const readNote = () => { markBatteryNoteRead(); setNoteRead(true); };

  // Each section starts at its top, not where the last one was scrolled to.
  // The braces matter: newer browsers return a promise here, which React would call as a cleanup and crash.
  useEffect(() => { void window.scrollTo(0, 0); }, [tab]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.isComposing || app.dialog) return;
      if (!connected || (app.proposal && !snapshot.output)) return;
      // The emergency key works everywhere, even in a field. Dialogs and unsent edits use Esc to cancel first.
      if (event.key === 'Escape' && (snapshot.output || app.job)) {
        event.preventDefault();
        return void turnOff();
      }
      if (target.matches('input, select, textarea')) return;
      // Other alphabets have no "o" to type, so go by the key's place there.
      const key = event.key.length > 1 || /[a-z]/i.test(event.key) ? event.key.toLowerCase() : event.code.replace('Key', '').toLowerCase();
      // Away from the readings, O only switches off.
      if (key === 'o') void (tab === 'control' ? toggleOutput() : turnOff());
      else if (key === 'b') setBench(!bench);
      else if (key === 'escape' && bench) setBench(false);
      else if (key === 'r') app.recordingSince ? void stopRecording() : startRecording();
      else if (tab !== 'control' || bench) return;
      else if (key === 'v' || key === 'i') document.getElementById(key === 'v' ? 'set-voltage' : 'set-current')?.focus();
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (bench && connected) return <Bench s={snapshot} onClose={() => setBench(false)} />;
  return (
    <div className="app">
      <header>
        <h1>WattEver</h1>
        <nav aria-label={t('Sections')} style={{ '--chars': labelWidth(TABS.map((name) => t(TAB_NAMES[name])).join('')) } as CSSProperties}>
          {TABS.map((name) => (
            <button key={name} aria-current={tab === name ? 'page' : undefined} onClick={() => setTab(name)}>
              {t(TAB_NAMES[name])}
            </button>
          ))}
        </nav>
        {connected && (
          <div className="connection">
            <span>{app.simulated ? t('Simulator') : `${info?.model} · ${t('firmware {version}', { version: info?.firmware ?? '' })}`}</span>
            <button onClick={requestDisconnect}>{t('Disconnect')}</button>
          </div>
        )}
      </header>

      {lostReason && status === 'disconnected' && (
        <div className="banner danger" role="alert">
          <p><strong>{t('Connection lost')}.</strong> {translateMessage(lostReason)}. {snapshot && !snapshot.output ? t('The output was off.') : t('The output may still be on. Check the supply.')} {t('If a battery is connected, disconnect it before you unplug the supply.')}</p>
          <button onClick={dismissLost}>{t('Hide')}</button>
        </div>
      )}
      {connected && !noteRead && !app.simulated && (
        <div className="banner" role="status">
          <p><strong>{t('Connecting a battery?')}</strong> {t('It can feed power back and damage the supply and its charger.')}</p>
          <button className="primary" onClick={() => { readNote(); setTab('info'); }}>{t('Read this first')}</button>
          <button onClick={readNote}>{t('Hide')}</button>
        </div>
      )}
      {connected && <Strip s={snapshot} compactOnly={tab === 'control'} />}
      <p className="sr-only" role="status">{connected ? spoken(snapshot) : ''}</p>
      {connected && snapshot.protection !== 'none' && <p className="sr-only" role="alert">{tripText(snapshot)}</p>}

      <div className="toasts">
        {app.sharing?.asking.map(({ id, address }) => (
          <div className="banner" role="alert" key={id}>
            <p><strong>{t('A phone wants to control the supply.')}</strong> {t('Its address is {address}. Only allow it if it is yours.', { address })}</p>
            <button onClick={() => void answerPhone(id, false)}>{t('Refuse')}</button>
            <button className="primary" onClick={() => void answerPhone(id, true)}>{t('Allow')}</button>
          </div>
        ))}
        {app.error && (
          <div className="banner error" role="alert">
            <p>{app.error}</p>
            {app.unsaved > 0 && <button onClick={() => { dismissError(); void stopRecording(); }}>{t('Try again')}</button>}
            {app.unsaved > 0 && <button onClick={() => { for (const { name, recording } of getUnsaved()) exportRecording(name, recording, 'csv'); }}>{t('Export CSV')}</button>}
            <button onClick={dismissError}>{t('Hide')}</button>
          </div>
        )}
        {app.notice && <div className="banner" role="status"><p>{app.notice}</p><button onClick={dismissNotice}>{t('Hide')}</button></div>}
      </div>

      <main>
        {tab === 'history' ? <HistoryPanel />
          : tab === 'automate' ? <AutomatePanel />
          : tab === 'battery' ? <BatteryPanel onInfo={() => setTab('info')} />
          : tab === 'info' ? <InfoPanel />
          : tab === 'settings' ? <Settings s={connected ? snapshot : null} />
          : !connected ? isRemote ? <Pair connecting={status === 'connecting'} /> : <Welcome connecting={status === 'connecting'} onSettings={() => setTab('settings')} />
          : <Control s={snapshot} onBench={() => setBench(true)} onSettings={() => setTab('settings')} />}
      </main>

      {app.proposal && <ChargeRequest key={app.proposal.id} proposal={app.proposal} />}
      {app.dialog?.kind === 'trip' && (
        <Dialog title={t('{name}: protection tripped', { name: t(TRIPS[app.dialog.protection]!) })} onClose={closeDialog}>
          <p>{t('The supply clears a trip and turns its output on with the same command. Fix the cause first: your load will be powered again.')}</p>
          <div className="actions">
            <button data-autofocus onClick={closeDialog}>{t('Keep output off')}</button>
            <button className="danger" onClick={() => { closeDialog(); void run((d) => d.setOutput(true, { clearTrip: true })); }}>{t('Clear and turn on')}</button>
          </div>
        </Dialog>
      )}
      {app.dialog?.kind === 'disconnect' && (
        <Dialog title={t('The output is on')} onClose={closeDialog}>
          <p>{t('The supply keeps its output on after you disconnect.')}</p>
          <div className="actions">
            <button onClick={closeDialog}>{t('Cancel')}</button>
            <button onClick={() => void disconnect(false)}>{t('Leave it on')}</button>
            <button className="primary" data-autofocus onClick={() => void disconnect(true)}>{t('Turn off and disconnect')}</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

const tripText = (s: Snapshot) => {
  const limit = { OVP: `${s.protections.ovp.toFixed(1)} V`, OCP: `${s.protections.ocp.toFixed(2)} A`, OPP: `${s.protections.opp.toFixed(0)} W`, OTP: `${s.protections.otp.toFixed(0)} °C`, LVP: `${s.protections.lvp.toFixed(1)} V` }[s.protection as string];
  const name = t(TRIPS[s.protection]!);
  return limit ? t('{name}: protection tripped (limit {limit}). The output is off.', { name, limit }) : t('{name}: protection tripped. The output is off.', { name });
};
const modeName = (s: Snapshot) => (s.mode === 'CC' ? t('Current limit reached, voltage lowered') : t('Constant voltage'));
/** Only what changes rarely: readings change twice a second and would never stop talking. */
const spoken = (s: Snapshot) => (s.output ? `${t('Output on')}. ${modeName(s)}` : t('Output off'));

/** Keeps the output state and an off switch in reach on every screen. */
function Strip({ s, compactOnly }: { s: Snapshot; compactOnly: boolean }) {
  const tripped = s.protection !== 'none';
  return (
    <div className={`strip ${tripped ? 'tripped' : s.output ? `on ${s.mode}` : ''} ${compactOnly ? 'compact-only' : ''}`}>
      <strong>{tripped ? t('{code} tripped', { code: s.protection }) : s.output ? `${t('On')} · ${s.mode}` : t('Output off')}</strong>
      <span className="strip-values" dir="ltr">{s.voltage.toFixed(3)} V&ensp;{amps(s.current)}&ensp;{watts(s.power)}</span>
      {s.output && <button onClick={() => void turnOff()}>{t('Turn off')}</button>}
    </div>
  );
}

function PowerSwitch({ s }: { s: Snapshot }) {
  const tripped = s.protection !== 'none';
  return (
    <button className={`power-switch ${tripped ? 'tripped' : s.output ? `on ${s.mode}` : ''}`} aria-pressed={s.output} aria-keyshortcuts={s.output ? 'Escape O' : 'O'} onClick={() => void toggleOutput()}>
      <strong>{tripped ? t('{code} tripped', { code: s.protection }) : s.output ? t('Output on') : t('Output off')}</strong>
      <span>{tripped ? tripText(s) : s.output ? `${s.mode} · ${modeName(s)}` : t('Press to turn on')}</span>
    </button>
  );
}

/** Readings that can be read from across the room. */
function Bench({ s, onClose }: { s: Snapshot; onClose: () => void }) {
  const { error } = useApp();
  return (
    <div className="bench">
      <section className="readouts" aria-label={t('Readings')}>
        <Readout kind="voltage" label={t('Voltage')} value={s.voltage} />
        <Readout kind="current" label={t('Current')} value={s.current} />
        <Readout kind="power" label={t('Power')} value={s.power} />
      </section>
      {error && <p className="hint" role="alert">{error}</p>}
      <div className="bench-actions">
        <PowerSwitch s={s} />
        <button onClick={onClose}>{t('Close bench view')}</button>
      </div>
    </div>
  );
}

function Pair({ connecting }: { connecting: boolean }) {
  const [code, setCode] = useState(() => (/^#\d{6}$/.test(location.hash) ? location.hash.slice(1) : ''));
  // The code should not stay in the address bar or the phone's history.
  // On this computer it stays, so that reloading the page simply reconnects.
  useEffect(() => {
    if (isAgentView) { if (code) void connectRemote(code); }
    else if (location.hash) history.replaceState(null, '', location.pathname);
  }, []);
  return (
    <form className="welcome" onSubmit={(e) => { e.preventDefault(); void connectRemote(code); }}>
      <h2>{t('Control your supply from here')}</h2>
      <p>{t('Enter the 6-digit code shown in WattEver on your computer.')}</p>
      <input className="pairing" aria-label={t('Pairing code')} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
      <button className="primary" disabled={connecting || code.length !== 6}>{connecting ? t('Connecting…') : t('Connect')}</button>
      {connecting && <p role="status">{t('If the computer asks, press Allow there.')}</p>}
      <p className="note">{t('Leaving this page does not change the output. Your computer stays in charge of the supply.')}</p>
    </form>
  );
}

function Welcome({ connecting, onSettings }: { connecting: boolean; onSettings: () => void }) {
  return (
    <div className="welcome">
      <h2>{t('Your bench supply, on a bigger screen')}</h2>
      <p>{t('Set, graph and log a DPS-150 or DPS-150P. Connecting never changes its output.')}</p>
      <div className="actions">
        <button className="primary" disabled={connecting || !usbSupport} onClick={() => void connectUsb()}>
          {connecting ? t('Connecting…') : t('Connect over USB')}
        </button>
        <button disabled={connecting} onClick={() => void connectSimulator()}>{t('Try the simulator')}</button>
      </div>
      {!usbSupport && <p className="note">{t('This browser can’t reach USB devices. Use Chrome, Edge or Firefox on a computer, or try the simulator here.')}</p>}
      {!keepPanel() && (
        <Hideable note="panel">{(dismiss) => <div className="warning">
          <p><strong>{t('The supply’s front panel is locked while WattEver is connected.')}</strong> {t('The supply only sends fast readings while the panel is locked: about twice a second, instead of every 2 seconds.')} {t('Its buttons and knob won’t respond. You can change this in Settings.')}</p>
          <div className="actions"><button onClick={onSettings}>{t('Open Settings')}</button>{dismiss()}</div>
        </div>}</Hideable>
      )}
      <p className="note">{t('Use the micro-USB data port; the USB-C port only supplies power.')}</p>
      <p className="note">{t('Connecting a battery to the output? Read the Safety page first.')}</p>
      <p className="note">{t('Unofficial, open-source software. Not affiliated with FNIRSI.')}</p>
      <ThemePicker />
    </div>
  );
}

function Readout({ kind, label, value }: { kind: Channel; label: string; value: number }) {
  const [figure, unit] = reading(kind, value);
  return <div className={`readout ${kind}`} role="group" aria-label={label} dir="ltr"><b>{figure}</b><span>{unit}</span></div>;
}

function Control({ s, onBench, onSettings }: { s: Snapshot; onBench: () => void; onSettings: () => void }) {
  const app = useApp();
  return (
    <div className="control">
      <section className="readouts" aria-label={t('Readings')}>
        <Readout kind="voltage" label={t('Voltage')} value={s.voltage} />
        <Readout kind="current" label={t('Current')} value={s.current} />
        <Readout kind="power" label={t('Power')} value={s.power} />
      </section>

      <aside>
        <PowerSwitch s={s} />
        <NumberField inputId="set-voltage" label={t('Voltage')} unit="V" value={s.voltageSet} min={LIMITS.voltage[0]} max={LIMITS.voltage[1]} step={0.1} digits={3} onCommit={(v) => run((d) => d.setVoltage(v))} />
        {s.voltageSet > s.maxVoltage && <p className="hint">{t('Your input only allows about {value}.', { value: `${s.maxVoltage.toFixed(1)} V` })}</p>}
        <NumberField inputId="set-current" label={t('Current limit')} unit="A" value={s.currentSet} min={LIMITS.current[0]} max={LIMITS.current[1]} step={0.1} digits={3} onCommit={(v) => run((d) => d.setCurrent(v))} />
        <div className="presets" role="group" dir="ltr" aria-label={t('Presets')}>
          {s.presets.map((p, i) => (
            <button key={i} aria-pressed={Math.abs(p.voltage - s.voltageSet) < 0.001 && Math.abs(p.current - s.currentSet) < 0.001}
              onClick={() => void run((d) => d.setBoth(+p.voltage.toFixed(4), +p.current.toFixed(4)))}>
              <strong>M{i + 1}</strong><span>{p.voltage.toFixed(2)} V</span><span>{p.current.toFixed(2)} A</span>
            </button>
          ))}
        </div>
        {s.output && <p className="note">{t('The output is on, so a preset applies to your load at once.')}</p>}
        {!isRemote && !app.device.panelMode && !app.simulated && (
          <Hideable note="panel">{(dismiss) => <p className="note">{t('The supply’s front panel is locked.')} {t('The supply only sends fast readings while the panel is locked: about twice a second, instead of every 2 seconds.')} <button className="link" onClick={onSettings}>{t('Change in Settings')}</button> {dismiss('link')}</p>}</Hideable>
        )}
        <dl>
          <div><dt>{t('Trips above')}</dt><dd><bdi>{+s.protections.ovp.toFixed(2)} V, {+s.protections.ocp.toFixed(2)} A</bdi></dd></div>
          <div><dt>{t('Input voltage')}</dt><dd><bdi>{s.inputVoltage.toFixed(2)} V</bdi></dd></div>
          <div><dt>{t('Supply temperature')}</dt><dd><bdi>{s.temperature.toFixed(1)} °C</bdi></dd></div>
          <div><dt>{t('Charge counted')}</dt><dd><bdi>{s.metering ? charge(s.ampHours) : t('Off in Settings')}</bdi></dd></div>
          <div><dt>{t('Energy counted')}</dt><dd><bdi>{s.metering ? energy(s.wattHours) : t('Off in Settings')}</bdi></dd></div>
        </dl>
        {app.actions.length > 0 && (
          <section className="agent-log">
            <h2>{t('Agent activity')}</h2>
            <ol dir="ltr" lang="en">{app.actions.map((a, i) => <li key={app.actions.length - i}><time>{clock(a.time)}</time> {a.text}</li>)}</ol>
          </section>
        )}
        {app.simulated && <SimulatedLoadPicker />}
      </aside>

      <div className="graph-area">
        <Graph recording={live} tick={app.tick} isLive />
        <div className="toolbar">
          <button className={app.recordingSince ? 'danger' : 'primary'} onClick={() => (app.recordingSince ? void stopRecording() : startRecording())}>
            {app.recordingSince ? t('Stop and save {time}', { time: elapsed(Date.now() - app.recordingSince) }) : t('Record')}
          </button>
          <button onClick={() => exportRecording('wattever-live', live, 'csv')}>{t('Export CSV')}</button>
          <button onClick={clearGraph}>{t('Clear graph')}</button>
          <button onClick={onBench}>{t('Bench view')}</button>
          <span className="shortcuts">{rich('Keys: {esc} output off, {o} output on or off, {v} voltage, {i} current, {r} record, {b} bench view', { esc: <kbd>Esc</kbd>, o: <kbd>O</kbd>, v: <kbd>V</kbd>, i: <kbd>I</kbd>, r: <kbd>R</kbd>, b: <kbd>B</kbd> })}</span>
        </div>
      </div>
    </div>
  );
}

function SimulatedLoadPicker() {
  const [ohms, setOhms] = useState(10);
  return (
    <label className="load">{t('Simulated load: {value}', { value: `${ohms} Ω` })}
      <input type="range" min={1} max={100} value={ohms} onChange={(e) => {
        const value = Number(e.target.value);
        setOhms(value);
        setSimulatedLoad({ kind: 'resistor', ohms: value });
      }} />
    </label>
  );
}

function Settings({ s }: { s: Snapshot | null }) {
  return (
    <div className="settings">
      {!isRemote && <SafeLimits />}
      {s && <SupplySettings s={s} />}
      <AppSettings />
      {!s && <p className="note">{t('Connect a supply to change its protections and presets.')}</p>}
      {s && isDesktopApp && <SharePanel />}
    </div>
  );
}

function SafeLimits() {
  const [guard, change] = useState(getGuard);
  const update = (next: Guard) => { setGuard(next); change(next); applyGuard(); };
  return (
    <section>
      <h2>{t('Safe limits')}</h2>
      <p>{t('Set the most your project can take. WattEver then refuses anything higher, including from programs, charging and phones. The supply’s own knob is not limited.')}</p>
      <LimitField label={t('Highest voltage')} toggle={t('Limit voltage')} unit="V" fallback={5} max={LIMITS.voltage[1]} value={guard.voltage} onChange={(voltage) => update({ ...guard, voltage })} />
      <LimitField label={t('Highest current')} toggle={t('Limit current')} unit="A" fallback={1} max={LIMITS.current[1]} value={guard.current} onChange={(current) => update({ ...guard, current })} />
    </section>
  );
}

function LimitField({ label, toggle, unit, value, fallback, max, onChange }: {
  label: string; toggle: string; unit: string; value: number | null; fallback: number; max: number; onChange: (value: number | null) => void;
}) {
  return (
    <>
      <label className="check"><input type="checkbox" checked={value !== null} onChange={(e) => onChange(e.target.checked ? fallback : null)} /> {toggle}</label>
      {value !== null && <NumberField label={label} unit={unit} step={0.1} digits={3} value={value} min={0} max={max} onCommit={async (v) => { onChange(v); return true; }} />}
    </>
  );
}

const THEMES: [Theme, string][] = [['system', N('System')], ['light', N('Light')], ['dark', N('Dark')]];

function ThemePicker() {
  const theme = useTheme();
  return (
    <div className="theme">
      <span id="theme-label">{t('Appearance')}</span>
      <div className="segments" role="group" aria-labelledby="theme-label">
        {THEMES.map(([value, label]) => <button key={value} aria-pressed={theme === value} onClick={() => setTheme(value)}>{t(label)}</button>)}
      </div>
    </div>
  );
}

function LanguagePicker() {
  useLanguage();
  const name = t('Language');
  return (
    <label className="theme">
      {/* The English word helps anyone who ended up in a language they cannot read. */}
      <span>{name === 'Language' ? name : `${name} (Language)`}</span>
      <select value={languageChoice() ?? ''} onChange={(e) => void setLanguage(e.target.value || null).catch(() => showError(t('That language could not be loaded. Check the internet connection.')))}>
        <option value="">{t('Same as this device')}</option>
        {Object.entries(LANGUAGES).map(([code, own]) => <option key={code} value={code} lang={code}>{own}</option>)}
      </select>
    </label>
  );
}

function AppSettings() {
  const [sound, change] = useState(soundOn);
  const [panel, setPanel] = useState(keepPanel);
  return (
    <section>
      <h2>{t('App')}</h2>
      {!isRemote && (
        <>
          <label className="check"><input type="checkbox" checked={panel} onChange={(e) => { const on = e.target.checked; setPanel(on); void setKeepPanel(on).then(() => setPanel(keepPanel())); }} /> {t('Keep the front panel usable while connected')}</label>
          <p className="note">{t('Readings then arrive every 2 seconds instead of about twice a second. Programs and charging still lock the panel while they run.')}</p>
        </>
      )}
      <LanguagePicker />
      <ThemePicker />
      <label className="check"><input type="checkbox" checked={sound} onChange={(e) => { setSound(e.target.checked); change(e.target.checked); }} /> {t('Sound when something trips, disconnects or finishes')}</label>
    </section>
  );
}

function SupplySettings({ s }: { s: Snapshot }) {
  return (
    <>
      <section>
        <h2>{t('Protections')}</h2>
        {PROTECTION_FIELDS.map((f) => (
          <NumberField key={f.name} label={t(f.label)} unit={f.unit} step={f.step} value={s.protections[f.name]}
            min={LIMITS[f.name][0]} max={LIMITS[f.name][1]} onCommit={(v) => run((d) => d.setProtection(f.name, v))} />
        ))}
      </section>
      <section>
        <h2>{t('Presets')}</h2>
        {s.presets.map((p, i) => (
          <div className="pair" key={i}>
            <NumberField label={t('{preset} voltage', { preset: `M${i + 1}` })} unit="V" step={0.1} value={p.voltage} min={0} max={LIMITS.voltage[1]} onCommit={(voltage) => run((d) => d.setPreset(i, { ...p, voltage }))} />
            <NumberField label={t('{preset} current', { preset: `M${i + 1}` })} unit="A" step={0.1} value={p.current} min={0} max={LIMITS.current[1]} onCommit={(current) => run((d) => d.setPreset(i, { ...p, current }))} />
          </div>
        ))}
      </section>
      <section>
        <h2>{t('Supply')}</h2>
        <NumberField label={t('Brightness')} unit="" digits={0} step={1} value={s.brightness} min={0} max={10} onCommit={(v) => run((d) => d.setBrightness(Math.round(v)))} />
        <NumberField label={t('Volume')} unit="" digits={0} step={1} value={s.volume} min={0} max={10} onCommit={(v) => run((d) => d.setVolume(Math.round(v)))} />
        <label className="check"><input type="checkbox" checked={s.metering} onChange={(e) => { const on = e.target.checked; void run((d) => d.setMetering(on)); }} /> {t('Count charge and energy')}</label>
      </section>
    </>
  );
}
