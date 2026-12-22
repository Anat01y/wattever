import type { Recording } from '@wattever/core';
import { axisLabels } from './format';
import { t } from './i18n';

const W = 900, H = 460, LEFT = 64, BOTTOM = 44, TOP = 12, RIGHT = 16;
const MAX_POINTS = 4000;

/** Rounds up to 1, 2 or 5 times a power of ten, so ticks are readable. */
function tickStep(span: number): number {
  const raw = span / 6;
  const power = 10 ** Math.floor(Math.log10(raw));
  return power * ([1, 2, 5, 10].find((m) => m * power >= raw) ?? 10);
}

/** Current against voltage: the characteristic curve of a diode, LED or lamp after a sweep. */
export function XyPlot({ recording }: { recording: Recording }) {
  const maxV = Math.max(0.5, (recording.stats('voltage')?.max ?? 0) * 1.05);
  const most = recording.stats('current')?.max ?? 0;
  const maxI = most < 0.5e-6 ? 0.01 : Math.max(5e-6, most * 1.1);
  const x = (v: number) => LEFT + (v / maxV) * (W - LEFT - RIGHT);
  const y = (i: number) => H - BOTTOM - (i / maxI) * (H - TOP - BOTTOM);
  const ticks = (max: number) => {
    const step = tickStep(max);
    return Array.from({ length: Math.floor(max / step) + 1 }, (_, i) => +(i * step).toPrecision(6));
  };
  const currents = ticks(maxI), labels = axisLabels(currents, 'A');
  const every = Math.ceil(recording.length / MAX_POINTS);
  const dots: string[] = [];
  for (let i = 0; i < recording.length; i += every) dots.push(`M${x(recording.voltage[i]!).toFixed(1)} ${y(recording.current[i]!).toFixed(1)}h0`);
  return (
    <svg className="xy" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t('Current against voltage')}>
      {ticks(maxV).map((v) => <g key={v}><path d={`M${x(v)} ${TOP}V${H - BOTTOM}`} /><text x={x(v)} y={H - BOTTOM + 20} textAnchor="middle">{v} V</text></g>)}
      {currents.map((i, n) => <g key={i}><path d={`M${LEFT} ${y(i)}H${W - RIGHT}`} /><text x={LEFT - 8} y={y(i) + 4} textAnchor="end">{labels[n]}</text></g>)}
      <path className="dots" d={dots.join('')} />
    </svg>
  );
}
