import { useEffect, useRef, useState } from 'react';
import uPlot from 'uplot';
import type { Channel, Recording } from '@wattever/core';

const CHANNELS: { key: Channel; label: string; unit: string }[] = [
  { key: 'voltage', label: 'Voltage', unit: 'V' },
  { key: 'current', label: 'Current', unit: 'A' },
  { key: 'power', label: 'Power', unit: 'W' },
];
const DARK = '(prefers-color-scheme: dark)';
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

  const [dark, setDark] = useState(() => matchMedia(DARK).matches);

  useEffect(() => {
    const query = matchMedia(DARK);
    const update = () => setDark(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const element = host.current!;
    // Canvas cannot parse light-dark(), so let the browser resolve each colour first.
    const probe = element.appendChild(document.createElement('i'));
    const color = (name: string) => {
      probe.style.color = `var(${name})`;
      return getComputedStyle(probe).color;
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
        ...CHANNELS.map(({ key, label, unit }): uPlot.Series => ({
          label, scale: key, stroke: color(`--${key}`), width: 2, points: { show: false },
          value: (_u, v) => (v == null ? '' : `${v.toFixed(3)} ${unit}`),
        })),
      ],
      cursor: { drag: { x: true, y: false, setScale: false } },
      hooks: {
        setSelect: [(u) => {
          if (u.select.width < 8) return;
          setZoom([u.posToVal(u.select.left, 'x'), u.posToVal(u.select.left + u.select.width, 'x')]);
          u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
        }],
      },
    }, [[], [], [], []], element);
    probe.remove();
    plot.current = chart;
    const resize = new ResizeObserver(() => {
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
  }, [hidden, dark]);

  const newest = (recording.time.at(-1) ?? Date.now()) / 1000;
  const oldest = (recording.time[0] ?? Date.now()) / 1000;
  const [from, to] = zoom ?? (seconds ? [newest - seconds, newest] : [oldest, Math.max(newest, oldest + 1)]);

  useEffect(() => {
    const chart = plot.current;
    if (!chart) return;
    // Resetting scales here is what makes the vertical axes fit data that is only set once.
    chart.setData([recording.time.map((t) => t / 1000), recording.voltage, recording.current, recording.power]);
    chart.setScale('x', { min: from, max: to });
  }, [recording, tick, from, to, dark, hidden]);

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
        <div className="toggles">
          {CHANNELS.map(({ key, label }) => (
            <label key={key} className={key}>
              <input type="checkbox" checked={!hidden.has(key)} onChange={() => {
                const next = new Set(hidden);
                if (!next.delete(key)) next.add(key);
                setHidden(next);
              }} />
              {label}
            </label>
          ))}
        </div>
      </div>
      <div className="plot" ref={host} />
      <table className="stats">
        <thead><tr><th>{zoom ? 'Zoomed range' : 'Visible range'}</th><th>Min</th><th>Average</th><th>Max</th></tr></thead>
        <tbody>
          {CHANNELS.map(({ key, label, unit }) => {
            const s = recording.stats(key, from * 1000, to * 1000);
            const show = (v?: number) => (v === undefined ? '–' : `${v.toFixed(3)} ${unit}`);
            return <tr key={key} className={key}><th>{label}</th><td>{show(s?.min)}</td><td>{show(s?.mean)}</td><td>{show(s?.max)}</td></tr>;
          })}
        </tbody>
      </table>
    </section>
  );
}
