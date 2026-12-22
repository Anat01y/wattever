import { useState } from 'react';
import { amps } from './format';
import { CHEMISTRIES, needsFastCharge, planCharge, type ChargePlan, type ChargeSettings, type Chemistry } from '@wattever/core';
import { Num } from './AutomatePanel';
import { Dialog, Hideable } from './controls';
import { charge, elapsed } from './format';
import { N, t, translateMessage } from './i18n';
import type { Proposal } from './transports/remote';
import { answerCharge, cancelJob, editBattery, startCharge, useApp } from './store';

const TYPES: Record<Chemistry, string> = {
  'li-ion': N('Li-ion / LiPo (4.20 V)'), 'li-ion-hv': N('Li-ion HV (4.35 V)'), lifepo4: N('LiFePO4 (3.65 V)'), 'lead-acid': N('Lead-acid (2.40 V)'), nimh: N('NiMH (slow, timed)'),
};
const PHASES = { checking: N('Checking the battery'), charging: N('Charging at constant current'), 'topping up': N('Topping up at constant voltage') };

const PlanFigures = ({ plan }: { plan: ChargePlan }) => (
  <dl>
    <div><dt>{t('Charge voltage')}</dt><dd><bdi>{plan.voltage.toFixed(2)} V</bdi></dd></div>
    <div><dt>{t('Charge current')}</dt><dd><bdi>{plan.current.toFixed(2)} A</bdi></dd></div>
    <div><dt>{t('Full when current falls to')}</dt><dd><bdi>{plan.cutoffAmps === null ? t('Not used, stops on time') : `${(plan.cutoffAmps * 1000).toFixed(0)} mA`}</bdi></dd></div>
    <div><dt>{t('Time limit')}</dt><dd><bdi>{(plan.maxSeconds / 3600).toFixed(1)} h</bdi></dd></div>
    <div><dt>{t('Capacity limit')}</dt><dd><bdi>{plan.maxAmpHours.toFixed(2)} Ah</bdi></dd></div>
    <div><dt>{t('Won’t start below')}</dt><dd><bdi>{plan.minPackVolts.toFixed(2)} V</bdi></dd></div>
  </dl>
);
const DamageText = () => <p><strong>{t('A battery can damage the supply.')}</strong> {t('If input power is lost, the battery can feed back into the supply and its USB-C charger. FNIRSI recommends a Schottky diode on the output. Disconnect the battery before you unplug the supply.')}</p>;
const AttendText = () => <p><strong>{t('Stay with a charging battery.')}</strong> {t('This app can’t see cell temperature or balance cells. Keep it open and in front: if it closes, is suspended or the cable is pulled, the supply keeps charging with no cutoff. Use packs with a protection circuit.')}</p>;
const FastWarning = ({ settings, accepted, onChange }: { settings: ChargeSettings; accepted: boolean; onChange: (accepted: boolean) => void }) => (
  <div className="warning" role="alert">
    <p><strong>{t('This is above 1C, the usual limit.')}</strong> {t('Charging at {rate} can overheat the battery, damage it or start a fire. Only continue if its datasheet allows a charge current of {current}. Watch its temperature yourself: this app can’t see it.', { rate: `${+(settings.chargeAmps / settings.capacityAh).toFixed(2)}C`, current: `${settings.chargeAmps} A` })}</p>
    <label className="check"><input type="checkbox" checked={accepted} onChange={(e) => onChange(e.target.checked)} /> {t('The datasheet allows this current, and I accept the risk')}</label>
  </div>
);

/** An agent wants to charge. Every warning is shown, because the person may never have opened the Battery screen. */
export function ChargeRequest({ proposal: { settings, plan, fast } }: { proposal: Proposal }) {
  const [confirmed, setConfirmed] = useState(false);
  const [fastAccepted, setFastAccepted] = useState(false);
  return (
    <Dialog title={t('The AI agent wants to charge a battery')} onClose={() => answerCharge(false)}>
      <div className="stack charge-request">
        {/* Focus here, not on a button: the window has to open at the figures to compare. */}
        <p data-autofocus tabIndex={-1}>{t('Compare this with the label on your battery. A wrong type or cell count can start a fire.')}</p>
        <dl>
          <div><dt>{t('Type')}</dt><dd>{t(TYPES[settings.chemistry])}</dd></div>
          <div><dt>{t('Cells in series')}</dt><dd>{settings.cells}</dd></div>
          <div><dt>{t('Capacity')}</dt><dd><bdi>{settings.capacityAh} Ah</bdi></dd></div>
        </dl>
        <h3>{t('Charge plan')}</h3>
        <PlanFigures plan={plan} />
        {fast && <FastWarning settings={settings} accepted={fastAccepted} onChange={setFastAccepted} />}
        <div className="warning"><DamageText /></div>
        <div className="warning"><AttendText /></div>
        <label className="check"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> {t('The type, cell count and polarity are correct')}</label>
        <div className="actions">
          <button onClick={() => answerCharge(false)}>{t('Refuse')}</button>
          <button className="primary" disabled={!confirmed || (fast && !fastAccepted)} onClick={() => answerCharge(true, fastAccepted)}>{t('Start charging')}</button>
        </div>
      </div>
    </Dialog>
  );
}

export function BatteryPanel({ onInfo }: { onInfo: () => void }) {
  const { job, device, simulated, battery } = useApp();
  const [confirmed, setConfirmed] = useState(false);
  const [fastAccepted, setFastAccepted] = useState(false);
  const s = device.snapshot;
  const connected = device.status === 'connected' && s !== null;
  const running = job?.kind === 'charge' ? job : null;
  // While charging, always show what is really running.
  const settings = running?.settings ?? battery;
  const change = (next: Partial<ChargeSettings>) => { editBattery({ ...settings, ...next }); setConfirmed(false); setFastAccepted(false); };
  const fast = needsFastCharge(settings);

  let plan: ChargePlan | null = null;
  let problem: string | null = null;
  try { plan = running?.plan ?? planCharge({ ...settings, allowFast: fastAccepted }, connected ? s.maxVoltage : 30); } catch (error) { problem = translateMessage((error as Error).message); }

  return (
    <div className="battery">
      <section className="stack">
        <h2>{t('Battery')}</h2>
        <fieldset disabled={!!running}>
          <label className="num"><span>{t('Type')}</span>
            <select value={settings.chemistry} onChange={(e) => change({ chemistry: e.target.value as Chemistry })}>
              {(Object.keys(CHEMISTRIES) as Chemistry[]).map((key) => <option key={key} value={key}>{t(TYPES[key])}</option>)}
            </select>
          </label>
          <Num label={t('Cells in series')} value={settings.cells} onChange={(v) => change({ cells: v ?? NaN })} />
          <Num label={t('Capacity')} unit="Ah" value={settings.capacityAh} onChange={(v) => change({ capacityAh: v ?? NaN })} />
          <Num label={t('Charge current')} unit="A" value={settings.chargeAmps} onChange={(v) => change({ chargeAmps: v ?? NaN })} />
        </fieldset>
        {fast && !running && (
          <FastWarning settings={settings} accepted={fastAccepted} onChange={(on) => { setFastAccepted(on); setConfirmed(false); }} />
        )}
        {problem && !(fast && !fastAccepted) && <p className="hint" role="status">{problem}</p>}
      </section>
      <section className="stack">
        <h2>{t('Charge plan')}</h2>
        {plan && <PlanFigures plan={plan} />}
        <Hideable note="batteryDamage">{(dismiss) => <div className="warning">
          <DamageText />
          <div className="actions"><button onClick={onInfo}>{t('Read the details')}</button>{dismiss()}</div>
        </div>}</Hideable>
        <Hideable note="batteryAttend">{(dismiss) => <div className="warning">
          <AttendText />
          {dismiss()}
        </div>}</Hideable>
        {running ? (
          <>
            <p>{t(PHASES[running.phase])}: <span dir="ltr">{s && `${s.voltage.toFixed(3)} V, ${amps(s.current)}`}</span></p>
            <p>{t('{time} so far, {charge} delivered', { time: elapsed(Date.now() - running.startedAt), charge: charge(Math.max(0, (s?.ampHours ?? 0) - running.startAh)) })}</p>
            <p className="sr-only" role="status">{t(PHASES[running.phase])}</p>
            <button className="danger big" onClick={cancelJob}>{t('Stop charging')}</button>
          </>
        ) : (
          <>
            <label className="check"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> {t('The type, cell count and polarity are correct')}</label>
            <button className="primary big" disabled={!connected || !plan || !confirmed || !!job} onClick={() => plan && void startCharge(plan, settings)}>
              {simulated ? t('Charge a simulated battery') : t('Start charging')}
            </button>
            {!connected && <p className="note">{t('Connect a supply or the simulator on the Control tab first.')}</p>}
          </>
        )}
      </section>
    </div>
  );
}
