/** The small line in a stat tile: the shape of the last values, without axis, with a dot on the newest one. */
import { createMemo, type JSX } from 'solid-js';
import { createGlide, type GlideNumbers } from './glide';

const width = 100;
const height = 28;
const inset = 3;

export function StatTrend(props: { values: readonly number[] }): JSX.Element {
  const drawn = createGlide(() => {
    const entries = new Map<string, GlideNumbers>(props.values.map((value, index) => [String(index), [value]]));
    entries.set('#y', [Math.min(...props.values), Math.max(...props.values)]);
    return entries;
  });
  const places = createMemo(() => {
    const [min = 0, max = 0] = drawn('#y');
    const span = max - min;
    return props.values.map((value, index) => {
      const share = span ? ((drawn(String(index))[0] ?? value) - min) / span : 0.5;
      const x = index / Math.max(1, props.values.length - 1) * width;
      const y = height - inset - share * (height - inset * 2);
      return `${x.toFixed(2)} ${y.toFixed(2)}`;
    });
  });
  // The dot is a line without length: with a stroke that does not scale it stays round while the drawing stretches.
  const end = () => places()[places().length - 1];
  return (
    <svg class="page-stat-trend" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={`M${places().join('L')}`} />
      <path class="page-stat-trend-end" d={`M${end()}L${end()}`} />
    </svg>
  );
}
