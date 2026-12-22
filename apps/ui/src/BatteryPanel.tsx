import { useState } from 'react';
import { CHEMISTRIES, planCharge, type ChargePlan, type ChargeSettings, type Chemistry } from '@wattever/core';
import { Num } from './AutomatePanel';
import { charge, elapsed } from './format';
import { cancelJob, editBattery, startCharge, useApp } from './store';

export function BatteryPanel({ onInfo }: { onInfo: () => void }) {
  const { job, device, simulated, battery } = useApp();
  const [confirmed, setConfirmed] = useState(false);
  const s = device.snapshot;
  const connected = device.status === 'connected' && s !== null;
  const running = job?.kind === 'charge' ? job : null;
  // While charging, always show what is really running.
  const settings = running?.settings ?? battery;
  const change = (next: Partial<ChargeSettings>) => { editBattery({ ...settings, ...next }); setConfirmed(false); };

  let plan: ChargePlan | null = null;
  let problem: string | null = null;
  try { plan = running?.plan ?? planCharge(settings, connected ? s.maxVoltage : 30); } catch (error) { problem = (error as Error).message; }

  return (
    <div className="battery">
      <section className="stack">
        <h2>Battery</h2>
        <fieldset disabled={!!running}>
          <label className="num"><span>Type</span>
            <select value={settings.chemistry} onChange={(e) => change({ chemistry: e.target.value as Chemistry })}>
              {Object.entries(CHEMISTRIES).map(([key, c]) => <option key={key} value={key}>{c.label}</option>)}
            </select>
          </label>
          <Num label="Cells in series" value={settings.cells} onChange={(v) => change({ cells: v ?? NaN })} />
          <Num label="Capacity" unit="Ah" value={settings.capacityAh} onChange={(v) => change({ capacityAh: v ?? NaN })} />
          <Num label="Charge current" unit="A" value={settings.chargeAmps} onChange={(v) => change({ chargeAmps: v ?? NaN })} />
        </fieldset>
        {problem && <p className="hint" role="status">{problem}</p>}
      </section>
      <section className="stack">
        <h2>Charge plan</h2>
        {plan && (
          <dl>
            <div><dt>Charge voltage</dt><dd>{plan.voltage.toFixed(2)} V</dd></div>
            <div><dt>Charge current</dt><dd>{plan.current.toFixed(2)} A</dd></div>
            <div><dt>Full when current falls to</dt><dd>{plan.cutoffAmps === null ? 'Not used, stops on time' : `${(plan.cutoffAmps * 1000).toFixed(0)} mA`}</dd></div>
            <div><dt>Time limit</dt><dd>{(plan.maxSeconds / 3600).toFixed(1)} h</dd></div>
            <div><dt>Capacity limit</dt><dd>{plan.maxAmpHours.toFixed(2)} Ah</dd></div>
            <div><dt>Won’t start below</dt><dd>{plan.minPackVolts.toFixed(2)} V</dd></div>
          </dl>
        )}
        <div className="warning">
          <p><strong>A battery can damage the supply.</strong> If input power is lost, the battery can feed back into the supply and its USB-C charger. FNIRSI recommends a Schottky diode on the output. Disconnect the battery before you unplug the supply.</p>
          <button onClick={onInfo}>Read the details</button>
        </div>
        <div className="warning">
          <p><strong>Stay with a charging battery.</strong> This app can’t see cell temperature or balance cells. Keep it open and in front: if it closes, is suspended or the cable is pulled, the supply keeps charging with no cutoff. Use packs with a protection circuit.</p>
        </div>
        {running ? (
          <>
            <p>{{ checking: 'Checking the battery', charging: 'Charging at constant current', 'topping up': 'Topping up at constant voltage' }[running.phase]}: {s?.voltage.toFixed(3)} V, {s?.current.toFixed(3)} A</p>
            <p>{elapsed(Date.now() - running.startedAt)} so far, {charge(Math.max(0, (s?.ampHours ?? 0) - running.startAh))} delivered</p>
            <p className="sr-only" role="status">{running.phase}</p>
            <button className="danger big" onClick={cancelJob}>Stop charging</button>
          </>
        ) : (
          <>
            <label className="check"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> The type, cell count and polarity are correct</label>
            <button className="primary big" disabled={!connected || !plan || !confirmed || !!job} onClick={() => plan && void startCharge(plan, settings)}>
              {simulated ? 'Charge a simulated battery' : 'Start charging'}
            </button>
            {!connected && <p className="note">Connect a supply or the simulator on the Control tab first.</p>}
          </>
        )}
      </section>
    </div>
  );
}
