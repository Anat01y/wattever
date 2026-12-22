import { useState } from 'react';
import { STOP_LABELS, parseProgram, validateProgram, type Program, type Step, type StopConditions } from '@wattever/core';
import { elapsed } from './format';
import { N, t, translateMessage } from './i18n';
import { download, pickText } from './HistoryPanel';
import { loadPrograms, savePrograms } from './programs';
import { cancelJob, editProgram, showError, startProgram, useApp } from './store';

const KINDS: Record<Step['kind'], { label: string; create: () => Step }> = {
  set: { label: N('Hold'), create: () => ({ kind: 'set', voltage: 5, current: 0.5, seconds: 5 }) },
  ramp: { label: N('Ramp'), create: () => ({ kind: 'ramp', quantity: 'voltage', from: 1, to: 5, seconds: 10 }) },
  sweep: { label: N('Sweep'), create: () => ({ kind: 'sweep', quantity: 'voltage', from: 1, to: 5, step: 0.5, dwellSeconds: 1 }) },
  output: { label: N('Output'), create: () => ({ kind: 'output', on: true }) },
};
const STOP_UNITS: Record<keyof StopConditions, string> = { currentAbove: 'A', currentBelow: 'A', voltageAbove: 'V', temperatureAbove: '°C', ampHours: 'Ah', seconds: 's' };
const STOPS = Object.keys(STOP_LABELS) as (keyof StopConditions)[];

export function Num({ label, unit, value, onChange, optional }: {
  label: string; unit?: string; value: number | undefined; optional?: boolean; onChange: (value: number | undefined) => void;
}) {
  const [text, setText] = useState(value === undefined || Number.isNaN(value) ? '' : String(value));
  return (
    <label className="num">
      <span>{label}{unit ? ` (${unit})` : ''}</span>
      <input inputMode="decimal" autoComplete="off" value={text} placeholder={optional ? t('Off') : ''} onChange={(e) => {
        setText(e.target.value);
        const raw = e.target.value.trim().replace(',', '.');
        onChange(raw === '' ? (optional ? undefined : NaN) : Number(raw));
      }} />
    </label>
  );
}

export function AutomatePanel() {
  const app = useApp();
  const { job, device } = app;
  const [saved, setSaved] = useState(loadPrograms);
  const [deleted, setDeleted] = useState<Program[] | null>(null);
  const [version, setVersion] = useState(0); // Remounts the inputs when another program is opened.
  const connected = device.status === 'connected';
  const running = job?.kind === 'program' ? job : null;
  const program = running?.program ?? app.program;
  const setProgram = editProgram;

  let problem: string | null = null;
  try { validateProgram(program); } catch (error) { problem = translateMessage((error as Error).message); }

  const setStep = (index: number, step: Step) => setProgram({ ...program, steps: program.steps.map((s, i) => (i === index ? step : s)) });
  const replaceSteps = (steps: Step[]) => { setProgram({ ...program, steps }); setVersion(version + 1); };
  const store = (programs: Program[]) => {
    try { savePrograms(programs); setSaved(programs); } catch (error) { showError(error); }
  };
  const open = (next: Program) => { setProgram(next); setVersion(version + 1); };
  const importFile = async () => {
    try {
      const text = await pickText('.json,application/json');
      if (text !== null) open(parseProgram(text));
    } catch (error) {
      showError(error);
    }
  };

  return (
    <div className="automate">
      <section>
        <div className="toolbar">
          <label className="num wide"><span>{t('Program name')}</span>
            <input disabled={!!running} value={program.name} maxLength={60} onChange={(e) => setProgram({ ...program, name: e.target.value })} />
          </label>
          <button disabled={!program.name.trim() || !!problem} onClick={() => store([program, ...saved.filter((p) => p.name !== program.name)])}>
            {saved.some((p) => p.name === program.name) ? t('Update saved') : t('Save')}
          </button>
          <button disabled={!!problem} onClick={() => download(`${program.name}.json`, JSON.stringify(program, null, 2), 'application/json')}>{t('Export')}</button>
          <button disabled={!!running} onClick={() => void importFile()}>{t('Import')}</button>
        </div>
        <ol key={version}>
          {program.steps.map((step, i) => (
            <li key={i} aria-current={running?.step === i ? 'step' : undefined}>
              <strong>{i + 1}. {t(KINDS[step.kind].label)}</strong>
              <fieldset className="fields" disabled={!!running}><StepFields step={step} onChange={(next) => setStep(i, next)} /></fieldset>
              <div className="row-actions">
                <button aria-label={t('Move step {n} up', { n: i + 1 })} disabled={i === 0 || !!running} onClick={() => {
                  const steps = [...program.steps];
                  [steps[i - 1], steps[i]] = [steps[i]!, steps[i - 1]!];
                  replaceSteps(steps);
                }}>{t('Up')}</button>
                <button aria-label={t('Remove step {n}', { n: i + 1 })} disabled={!!running} onClick={() => replaceSteps(program.steps.filter((_, k) => k !== i))}>{t('Remove')}</button>
              </div>
            </li>
          ))}
        </ol>
        <div className="toolbar">
          {Object.entries(KINDS).map(([kind, { label, create }]) => (
            <button key={kind} disabled={!!running} onClick={() => replaceSteps([...program.steps, create()])}>+ {t(label)}</button>
          ))}
        </div>
      </section>
      <div className="run-bar">
        {running
          ? <button className="danger big" onClick={cancelJob}>{t('Stop and turn output off')}</button>
          : <button className="primary big" disabled={!connected || !!problem || !!job} onClick={() => void startProgram(program)}>{t('Run program')}</button>}
        {!connected && <p className="note">{t('Connect a supply or the simulator on the Control tab first.')}</p>}
        {problem && <p className="hint" role="status">{problem}</p>}
        {running && <p>{t('Step {step} of {steps}, run {run} of {runs}, {time} so far', { step: running.step + 1, steps: program.steps.length, run: running.cycle + 1, runs: program.repeat, time: elapsed(running.elapsedSeconds * 1000) })}</p>}
      </div>
      <aside>
        <p className="note">{t('The output turns off when a program ends, stops or fails. Keep this app open and in front: if it closes, is suspended or the cable is pulled, the supply keeps running at its last setting, so don’t leave a risky load unattended.')}</p>
        <fieldset key={version} disabled={!!running}>
          <Num label={t('Times to run')} value={program.repeat} onChange={(v) => setProgram({ ...program, repeat: v ?? NaN })} />
          <h2>{t('Stop early when')}</h2>
          {STOPS.map((key) => (
            <Num key={key} label={t(STOP_LABELS[key])} unit={STOP_UNITS[key]} optional value={program.stop[key]} onChange={(v) => setProgram({ ...program, stop: { ...program.stop, [key]: v } })} />
          ))}
        </fieldset>
        {saved.length > 0 && <h2>{t('Saved programs')}</h2>}
        {saved.map((p) => (
          <div className="saved" key={p.name}>
            <button disabled={!!running} onClick={() => open(p)}>{p.name}</button>
            <button aria-label={t('Delete {name}', { name: p.name })} onClick={() => { setDeleted(saved); store(saved.filter((other) => other !== p)); }}>{t('Delete')}</button>
          </div>
        ))}
        {deleted && <button onClick={() => { store(deleted); setDeleted(null); }}>{t('Undo delete')}</button>}
      </aside>
    </div>
  );
}

function StepFields({ step, onChange }: { step: Step; onChange: (step: Step) => void }) {
  if (step.kind === 'output') {
    return (
      <label className="num"><span>{t('Switch output')}</span>
        <select value={step.on ? 'on' : 'off'} onChange={(e) => onChange({ ...step, on: e.target.value === 'on' })}><option value="on">{t('On')}</option><option value="off">{t('Off')}</option></select>
      </label>
    );
  }
  if (step.kind === 'set') {
    return (
      <>
        <Num label={t('Voltage')} unit="V" value={step.voltage} onChange={(v) => onChange({ ...step, voltage: v ?? NaN })} />
        <Num label={t('Current limit')} unit="A" value={step.current} onChange={(v) => onChange({ ...step, current: v ?? NaN })} />
        <Num label={t('Time')} unit="s" value={step.seconds} onChange={(v) => onChange({ ...step, seconds: v ?? NaN })} />
      </>
    );
  }
  const unit = step.quantity === 'voltage' ? 'V' : 'A';
  return (
    <>
      <label className="num"><span>{t('Change')}</span>
        <select value={step.quantity} onChange={(e) => onChange({ ...step, quantity: e.target.value as 'voltage' | 'current' })}>
          <option value="voltage">{t('Voltage')}</option><option value="current">{t('Current limit')}</option>
        </select>
      </label>
      <Num label={t('From')} unit={unit} value={step.from} onChange={(v) => onChange({ ...step, from: v ?? NaN })} />
      <Num label={t('To')} unit={unit} value={step.to} onChange={(v) => onChange({ ...step, to: v ?? NaN })} />
      {step.kind === 'ramp'
        ? <Num label={t('Time')} unit="s" value={step.seconds} onChange={(v) => onChange({ ...step, seconds: v ?? NaN })} />
        : <>
            <Num label={t('Step')} unit={unit} value={step.step} onChange={(v) => onChange({ ...step, step: v ?? NaN })} />
            <Num label={t('Time per step')} unit="s" value={step.dwellSeconds} onChange={(v) => onChange({ ...step, dwellSeconds: v ?? NaN })} />
          </>}
    </>
  );
}
