import { useEffect, useRef, useState } from 'react';
import uPlot from 'uplot';
import type { Channel, Recording } from '@wattever/core';
import { useIsDark } from './theme';

/** Dashes tell the lines apart without colour. */
const CHANNELS: { key: Channel; label: string; unit: string; dash: number[] }[] = [
  { key: 'voltage', label: 'Voltage', unit: 'V', dash: [] },
  { key: 'current', label: 'Current', unit: 'A', dash: [10, 4] },
  { key: 'power', label: 'Power', unit: 'W', dash: [2, 4] },
];
const WINDOWS = [
  { label: '1 min', seconds: 60 },
  { label: '10 min', seconds: 600 },
  { label: '1 h', seconds: 3600 },
  { label: 'All', seconds: 0 },
];

/** Live or saved graph. Drag to zoom; choosing a window returns to following. */
export function Graph({ recording, tick, isLive }: { recording: Recording; tick: number; isLive: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const [seconds, setSeconds] = useState(isLive ? 60 : 0);
  const [zoom, setZoom] = useState<[number, number] | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<Channel>>(new Set());

  const dark = useIsDark();
  const [narrow, setNarrow] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  /** Cursor times in milliseconds. */
  const [marks, setMarks] = useState<number[]>([]);
  const latest = useRef({ measuring, marks });
  latest.current = { measuring, marks };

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
      values: (_u, ticks) => ticks.map((v) => `${+v.toFixed(3)} ${unit}`), grid: { show: false }, ticks: { show: false }, ...extra,
    });
    // Different headroom per channel keeps proportional lines (a steady resistive load) apart.
    const floor = (minSpan: number, headroom: number): uPlot.Range.Function =>
      (_u, _min, max) => [0, Math.max(minSpan, (max ?? 0) * headroom)];
    const chart = new uPlot({
      width: element.clientWidth, height: element.clientHeight,
      scales: { voltage: { range: floor(1, 1.1) }, current: { range: floor(0.1, 1.4) }, power: { range: floor(0.5, 1.9) } },
      axes: [
        { stroke: color('--muted'), grid: { stroke: color('--line'), width: 1 }, ticks: { show: false }, font: '12px Figtree Variable, sans-serif' },
        axis('voltage', 'V', { grid: { show: true, stroke: color('--line'), width: 1 } }),
        axis('current', 'A', { side: 1 }),
        axis('power', 'W', { side: 1 }),
      ],
      series: [
        {},
        ...CHANNELS.map(({ key, label, unit, dash }): uPlot.Series => ({
          label, scale: key, stroke: color(`--${key}`), width: 2, dash, points: { show: false },
          value: (_u, v) => (v == null ? '' : `${v.toFixed(3)} ${unit}`),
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
            const x = u.valToPos(mark / 1000, 'x', true);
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
          setZoom([u.posToVal(u.select.left, 'x'), u.posToVal(u.select.left + u.select.width, 'x')]);
          u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
        }],
      },
    }, [[], [], [], []], element);
    plot.current = chart;
    let downX = 0;
    chart.over.addEventListener('pointerdown', (e) => { downX = e.clientX; });
    chart.over.addEventListener('click', (e) => {
      if (!latest.current.measuring || Math.abs(e.clientX - downX) > 6) return;
      const time = chart.posToVal(e.offsetX, 'x') * 1000;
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
  }, [dark]);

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
  }, [hidden, dark, narrow]);

  const newest = (recording.time.at(-1) ?? Date.now()) / 1000;
  const oldest = (recording.time[0] ?? Date.now()) / 1000;
  const [from, to] = zoom ?? (seconds ? [newest - seconds, newest] : [oldest, Math.max(newest, oldest + 1)]);

  useEffect(() => {
    const chart = plot.current;
    if (!chart) return;
    // Resetting scales here is what makes the vertical axes fit data that is only set once.
    chart.setData([recording.time.map((t) => t / 1000), recording.voltage, recording.current, recording.power]);
    chart.setScale('x', { min: from, max: to });
  }, [recording, tick, from, to, dark, hidden, marks]);

  return (
    <section className="graph" aria-label="Graph">
      <div className="toolbar">
        <div className="segments" role="group" aria-label="Time range">
          {WINDOWS.map((w) => (
            <button key={w.label} aria-pressed={!zoom && seconds === w.seconds} onClick={() => { setZoom(null); setSeconds(w.seconds); }}>
              {w.label}
            </button>
          ))}
        </div>
        <button aria-pressed={measuring} onClick={() => { setMeasuring(!measuring); setMarks([]); }}>Measure</button>
        <div className="toggles">
          {CHANNELS.map(({ key, label, dash }) => (
            <label key={key} className={key}>
              <input type="checkbox" checked={!hidden.has(key)} onChange={() => {
                const next = new Set(hidden);
                if (!next.delete(key)) next.add(key);
                setHidden(next);
              }} />
              {label} <svg className="dash" viewBox="0 0 26 4" aria-hidden="true"><path d="M0 2h26" strokeDasharray={dash.join(' ')} /></svg>
            </label>
          ))}
        </div>
      </div>
      <div className="plot" ref={host} role="img" aria-label="Graph of voltage, current and power. The table below has the figures." />
      {measuring && <Measurement recording={recording} marks={marks} />}
      <table className="stats">
        <thead><tr><th scope="col">{zoom ? 'Zoomed range' : 'Visible range'}</th><th scope="col">Min</th><th scope="col">Average</th><th scope="col">Max</th></tr></thead>
        <tbody>
          {CHANNELS.map(({ key, label, unit }) => {
            const s = recording.stats(key, from * 1000, to * 1000);
            const show = (v?: number) => (v === undefined ? '–' : `${v.toFixed(3)} ${unit}`);
            return <tr key={key} className={key}><th scope="row">{label}</th><td>{show(s?.min)}</td><td>{show(s?.mean)}</td><td>{show(s?.max)}</td></tr>;
          })}
        </tbody>
      </table>
    </section>
  );
}

function Measurement({ recording, marks }: { recording: Recording; marks: number[] }) {
  if (marks.length < 2) return <p className="note" role="status">Click the graph to place cursor {marks.length ? 'B' : 'A'}.</p>;
  const [a, b] = marks.map((mark) => recording.indexAt(mark)) as [number, number];
  if (a < 0) return null;
  const part = recording.slice(recording.time[a]!, recording.time[b]!);
  const change = (channel: Channel) => {
    const value = recording[channel][b]! - recording[channel][a]!;
    return `${value < 0 ? '−' : '+'}${Math.abs(value).toFixed(3)}`;
  };
  return (
    <dl className="measurement" role="status">
      <div><dt>A to B</dt><dd>{((recording.time[b]! - recording.time[a]!) / 1000).toFixed(2)} s</dd></div>
      <div><dt>Voltage</dt><dd>{change('voltage')} V</dd></div>
      <div><dt>Current</dt><dd>{change('current')} A</dd></div>
      <div><dt>Charge</dt><dd>{(part.ampHours * 1000).toFixed(3)} mAh</dd></div>
      <div><dt>Energy</dt><dd>{(part.wattHours * 1000).toFixed(3)} mWh</dd></div>
    </dl>
  );
}
