import { useEffect, useRef, useState } from 'react';
import uPlot from 'uplot';
import { MAX_GAP_MS, type Channel, type Recording } from '@wattever/core';
import { amps, axisLabels, charge, clock, clockMinutes, duration, elapsed, energy, reading } from './format';
import { N, t, useLanguage } from './i18n';
import { useIsDark } from './theme';

/** Dashes tell the lines apart without colour. */
const CHANNELS: { key: Channel; label: string; unit: string; dash: number[] }[] = [
  { key: 'voltage', label: N('Voltage'), unit: 'V', dash: [] },
  { key: 'current', label: N('Current'), unit: 'A', dash: [10, 4] },
  { key: 'power', label: N('Power'), unit: 'W', dash: [2, 4] },
];
const WINDOWS = [
  { label: N('1 min'), seconds: 60 },
  { label: N('10 min'), seconds: 600 },
  { label: N('1 h'), seconds: 3600 },
  { label: N('All'), seconds: 0 },
];

/** Steps people count time in, from a tenth of a second to a day. */
const TIME_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14_400, 21_600, 43_200, 86_400];
/** Fewer than about three readings would leave the graph empty. */
const MIN_ZOOM_S = 2;

/** Columns for the chart. A pause in the readings breaks the line instead of drawing values nobody measured. */
function columns(r: Recording, base: number): uPlot.AlignedData {
  const x: number[] = [], v: (number | null)[] = [], a: (number | null)[] = [], w: (number | null)[] = [];
  for (let i = 0; i < r.length; i++) {
    if (i && r.time[i]! - r.time[i - 1]! > MAX_GAP_MS) { x.push((r.time[i - 1]! + 1 - base) / 1000); v.push(null); a.push(null); w.push(null); }
    x.push((r.time[i]! - base) / 1000); v.push(r.voltage[i]!); a.push(r.current[i]!); w.push(r.power[i]!);
  }
  return [x, v, a, w];
}

/** Live or saved graph. Drag to zoom; choosing a window returns to following. */
export function Graph({ recording, tick, isLive }: { recording: Recording; tick: number; isLive: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const [seconds, setSeconds] = useState(isLive ? 60 : 0);
  const [zoom, setZoom] = useState<[number, number] | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<Channel>>(new Set());

  const dark = useIsDark();
  const language = useLanguage();
  const [narrow, setNarrow] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  /** Cursor times in milliseconds. */
  const [marks, setMarks] = useState<number[]>([]);
  // Live graphs run on the clock. In a saved one, the time since its start says more.
  const base = isLive ? 0 : (recording.time[0] ?? 0);
  const latest = useRef({ measuring, marks, recording, base });
  latest.current = { measuring, marks, recording, base };

  useEffect(() => {
    const element = host.current!;
    // Canvas cannot parse light-dark(), so let the browser resolve each colour first.
    const color = (name: string) => {
      const probe = element.appendChild(document.createElement('i'));
      probe.style.color = `var(${name})`;
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const axis = (scale: string, unit: string, extra: Partial<uPlot.Axis> = {}): uPlot.Axis => ({
      scale, size: 60, stroke: color(`--${scale}`), font: '12px Figtree Variable, sans-serif',
      values: (_u, ticks) => axisLabels(ticks, unit), grid: { show: false }, ticks: { show: false }, ...extra,
    });
    // Different headroom per channel keeps proportional lines (a steady resistive load) apart.
    // An idle output keeps a normal scale, so its noise stays a flat line. Anything above that may fill the graph.
    const floor = (idle: number, headroom: number, smallest = idle): uPlot.Range.Function =>
      (_u, _min, max) => [0, (max ?? 0) < 0.5e-6 ? idle : Math.max(smallest, max! * headroom)];
    const chart = new uPlot({
      width: element.clientWidth, height: element.clientHeight,
      scales: { x: { time: false }, voltage: { range: floor(1, 1.1) }, current: { range: floor(0.1, 1.4, 5e-6) }, power: { range: floor(0.5, 1.9, 5e-6) } },
      axes: [
        {
          stroke: color('--muted'), grid: { stroke: color('--line'), width: 1 }, ticks: { show: false }, font: '12px Figtree Variable, sans-serif',
          incrs: TIME_STEPS, space: 84,
          values: (_u, ticks, _axis, _space, step) => ticks.map((t) => (!isLive ? elapsed(t * 1000, step < 1 ? 1 : 0)
            : step >= 60 ? clockMinutes(t * 1000) : clock(t * 1000, step < 1 ? 1 : 0))),
        },
        axis('voltage', 'V', { grid: { show: true, stroke: color('--line'), width: 1 } }),
        axis('current', 'A', { side: 1 }),
        axis('power', 'W', { side: 1 }),
      ],
      series: [
        { label: t('Time'), value: (_u, t) => (t == null ? '' : isLive ? clock(t * 1000, 1) : `${elapsed(t * 1000, 1)} (${clock(t * 1000 + latest.current.base, 1)})`) },
        ...CHANNELS.map(({ key, label, dash }): uPlot.Series => ({
          label: t(label), scale: key, stroke: color(`--${key}`), width: 2, dash, points: { size: 6, space: 14 }, // Real readings appear as dots once there is room.
          value: (_u, v) => (v == null ? '' : reading(key, v).join(' ')),
        })),
      ],
      cursor: { drag: { x: true, y: false, setScale: false } },
      hooks: {
        draw: [(u) => {
          const { ctx, bbox } = u;
          ctx.save();
          ctx.strokeStyle = ctx.fillStyle = color('--ink');
          ctx.lineWidth = 2 * devicePixelRatio;
          ctx.setLineDash([]);
          ctx.font = `700 ${13 * devicePixelRatio}px Figtree Variable, sans-serif`;
          latest.current.marks.forEach((mark, i) => {
            const x = u.valToPos((mark - latest.current.base) / 1000, 'x', true);
            if (x < bbox.left || x > bbox.left + bbox.width) return;
            ctx.beginPath();
            ctx.moveTo(x, bbox.top);
            ctx.lineTo(x, bbox.top + bbox.height);
            ctx.stroke();
            ctx.fillText('AB'[i]!, x + 5 * devicePixelRatio, bbox.top + 14 * devicePixelRatio);
          });
          ctx.restore();
        }],
        setSelect: [(u) => {
          if (u.select.width < 8) return;
          const [a, b] = [u.posToVal(u.select.left, 'x'), u.posToVal(u.select.left + u.select.width, 'x')];
          const extra = Math.max(0, MIN_ZOOM_S - (b - a)) / 2;
          setZoom([a - extra, b + extra]);
          u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
        }],
      },
    }, [[], [], [], []], element);
    plot.current = chart;
    let downX = 0;
    chart.over.addEventListener('pointerdown', (e) => { downX = e.clientX; });
    chart.over.addEventListener('click', (e) => {
      if (!latest.current.measuring || Math.abs(e.clientX - downX) > 6) return;
      // Cursors sit on real readings, so the line and its figures always belong together.
      const { recording: shown, base: start } = latest.current;
      const time = shown.time[shown.indexAt(chart.posToVal(e.offsetX, 'x') * 1000 + start)];
      if (time === undefined) return;
      setMarks((old) => (old.length === 1 ? [old[0]!, time].sort((a, b) => a - b) : [time]));
    });
    // uPlot only listens to the mouse, so give touch the same drag to zoom.
    let touch: number | null = null;
    const left = (e: PointerEvent) => Math.min(chart.over.clientWidth, Math.max(0, e.clientX - chart.over.getBoundingClientRect().left));
    chart.over.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') touch = left(e); });
    chart.over.addEventListener('pointermove', (e) => {
      if (touch === null) return;
      const now = left(e);
      chart.setSelect({ left: Math.min(touch, now), top: 0, width: Math.abs(now - touch), height: chart.over.clientHeight }, false);
    });
    chart.over.addEventListener('pointerup', () => { if (touch !== null) { touch = null; chart.setSelect({ ...chart.select }, true); } });
    chart.over.addEventListener('pointercancel', () => { touch = null; chart.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false); });
    const resize = new ResizeObserver(() => {
      setNarrow(element.clientWidth < 560);
      const legend = element.querySelector<HTMLElement>('.u-legend')?.offsetHeight ?? 0;
      chart.setSize({ width: element.clientWidth, height: Math.max(160, element.clientHeight - legend) });
    });
    resize.observe(element);
    return () => {
      resize.disconnect();
      chart.destroy();
      plot.current = null;
    };
  }, [dark, isLive, language]);

  useEffect(() => {
    const chart = plot.current;
    if (!chart) return;
    CHANNELS.forEach(({ key }, i) => {
      const show = !hidden.has(key);
      // setSeries also clears the series' vertical scale, so skip calls that change nothing.
      if (chart.series[i + 1]!.show !== show) chart.setSeries(i + 1, { show });
    });
    // Three axes would leave a phone no room for the graph. Hide lines to choose another axis.
    const first = CHANNELS.findIndex(({ key }) => !hidden.has(key));
    chart.axes.forEach((axis, i) => { if (i > 0) axis.show = narrow ? i - 1 === first : !hidden.has(CHANNELS[i - 1]!.key); });
    // uPlot only gives the hidden axes' space back when the size really changes.
    const { width, height } = chart;
    chart.setSize({ width: width - 1, height });
    chart.setSize({ width, height });
  }, [hidden, dark, narrow, language]);

  const newest = ((recording.time.at(-1) ?? Date.now()) - base) / 1000;
  const oldest = ((recording.time[0] ?? Date.now()) - base) / 1000;
  const [from, to] = zoom ?? (seconds ? [newest - seconds, newest] : [oldest, Math.max(newest, oldest + 1)]);

  useEffect(() => {
    const chart = plot.current;
    if (!chart) return;
    // Resetting scales here is what makes the vertical axes fit data that is only set once.
    chart.setData(columns(recording, base));
    chart.setScale('x', { min: from, max: to });
  }, [recording, tick, from, to, dark, hidden, marks, base, language]);

  const range = [from * 1000 + base, to * 1000 + base] as const;
  const { count, intervalMs } = recording.density(...range);

  return (
    <section className="graph" aria-label={t('Graph')}>
      <div className="toolbar">
        <div className="segments" role="group" aria-label={t('Time range')}>
          {WINDOWS.map((w) => (
            <button key={w.label} aria-pressed={!zoom && seconds === w.seconds} onClick={() => { setZoom(null); setSeconds(w.seconds); }}>
              {t(w.label)}
            </button>
          ))}
        </div>
        {zoom && <button onClick={() => setZoom(null)}>{isLive ? t('Back to live') : t('Reset zoom')}</button>}
        <button aria-pressed={measuring} onClick={() => { setMeasuring(!measuring); setMarks([]); }}>{t('Measure')}</button>
        <div className="toggles">
          {CHANNELS.map(({ key, label, dash }) => (
            <label key={key} className={key}>
              <input type="checkbox" checked={!hidden.has(key)} onChange={() => {
                const next = new Set(hidden);
                if (!next.delete(key)) next.add(key);
                setHidden(next);
              }} />
              {t(label)} <svg className="dash" viewBox="0 0 26 4" aria-hidden="true"><path d="M0 2h26" strokeDasharray={dash.join(' ')} /></svg>
            </label>
          ))}
        </div>
      </div>
      <div className="plot" ref={host} dir="ltr" role="img" aria-label={t('Graph of voltage, current and power. The table below has the figures.')} />
      {measuring && <Measurement recording={recording} marks={marks} />}
      <table className="stats">
        <thead><tr><th scope="col">{zoom ? t('Zoomed range') : t('Visible range')}</th><th scope="col">{t('Min')}</th><th scope="col">{t('Average')}</th><th scope="col">{t('Max')}</th></tr></thead>
        <tbody>
          {CHANNELS.map(({ key, label }) => {
            const s = recording.stats(key, ...range);
            const show = (v?: number) => (v === undefined ? '–' : reading(key, v).join(' '));
            return <tr key={key} className={key}><th scope="row">{t(label)}</th>{[s?.min, s?.mean, s?.max].map((v, i) => <td key={i}><bdi>{show(v)}</bdi></td>)}</tr>;
          })}
        </tbody>
      </table>
      {intervalMs !== null && (
        <p className="note">{t('Readings: {count}, one about every {interval}. A shorter spike can be missed or look lower than it was.', { count, interval: `${(intervalMs / 1000).toFixed(1)} s` })}</p>
      )}
    </section>
  );
}

function Measurement({ recording, marks }: { recording: Recording; marks: number[] }) {
  if (marks.length < 2) return <p className="note" role="status">{t('Click the graph to place cursor {cursor}.', { cursor: marks.length ? 'B' : 'A' })}</p>;
  const [a, b] = marks.map((mark) => recording.indexAt(mark)) as [number, number];
  if (a < 0) return null;
  const part = recording.slice(recording.time[a]!, recording.time[b]!);
  const mean = part.stats('current')?.mean ?? 0;
  const change = (channel: Channel) => {
    const value = recording[channel][b]! - recording[channel][a]!;
    return `${value < 0 ? '−' : '+'}${reading(channel, Math.abs(value)).join(' ')}`;
  };
  return (
    <dl className="measurement" role="status">
      <div><dt>{t('A to B')}</dt><dd><bdi>{duration(recording.time[b]! - recording.time[a]!)}</bdi></dd></div>
      <div><dt>{t('Voltage change')}</dt><dd><bdi>{change('voltage')}</bdi></dd></div>
      <div><dt>{t('Current change')}</dt><dd><bdi>{change('current')}</bdi></dd></div>
      <div><dt>{t('Average current')}</dt><dd><bdi>{amps(mean)}</bdi></dd></div>
      <div><dt>{t('Charge')}</dt><dd><bdi>{charge(part.ampHours)}</bdi></dd></div>
      <div><dt>{t('Energy')}</dt><dd><bdi>{energy(part.wattHours)}</bdi></dd></div>
    </dl>
  );
}
