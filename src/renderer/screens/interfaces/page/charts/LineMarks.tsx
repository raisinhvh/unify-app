/**
 * Lines of a chart. Where days are missing the line does not pretend: the gap is bridged by a faint dashed line, and a
 * point with no neighbours is a dot.
 */
import { createMemo, For, Index, Show, type JSX } from 'solid-js';
import type { GlideNumbers } from './glide';
import { colorOf } from './plot';

/** A step this much longer than usual is a gap. Months differ by a tenth, so that is not one. */
const gapFactor = 1.6;

interface Spot {
  x: number;
  y: number;
}

interface Pieces {
  solid: string;
  bridges: string;
  alone: Spot[];
  area: string;
}

function linePath(spots: readonly Spot[]): string {
  return spots.map((spot, index) => `${index ? 'L' : 'M'}${spot.x.toFixed(2)} ${spot.y.toFixed(2)}`).join('');
}

export function LineMarks(props: {
  points: () => readonly GlideNumbers[];
  series: number;
  step: number;
  /** Fill the area under a single line. */
  wash: boolean;
  active: number | undefined;
  xAt: (position: number) => number;
  yAt: (value: number) => number;
}): JSX.Element {
  const indexes = createMemo(() => Array.from({ length: props.series }, (_, index) => index));

  const piecesOf = (series: number): Pieces => {
    const runs: Spot[][] = [];
    let before: number | undefined;
    let broken = true;
    for (const numbers of props.points()) {
      const position = numbers[0] ?? 0;
      const value = numbers[series + 1];
      if (value === undefined) {
        broken = true;
        continue;
      }
      if (broken || (before !== undefined && position - before > props.step * gapFactor)) {
        runs.push([]);
      }
      runs[runs.length - 1].push({ x: props.xAt(position), y: props.yAt(value) });
      before = position;
      broken = false;
    }
    const long = runs.filter(run => run.length > 1);
    const zero = props.wash ? props.yAt(0) : 0;
    return {
      solid: long.map(linePath).join(''),
      bridges: runs.slice(1).map((run, index) => linePath([runs[index][runs[index].length - 1], run[0]])).join(''),
      alone: runs.filter(run => run.length === 1).map(run => run[0]),
      area: props.wash
        ? long.map(run => `${linePath(run)}L${run[run.length - 1].x.toFixed(2)} ${zero}L${run[0].x.toFixed(2)} ${zero}Z`).join('')
        : '',
    };
  };

  return (
    <For each={indexes()}>
      {series => {
        const pieces = createMemo(() => piecesOf(series));
        const activeSpot = (): Spot | undefined => {
          const numbers = props.active === undefined ? undefined : props.points()[props.active];
          const value = numbers?.[series + 1];
          return numbers && value !== undefined ? { x: props.xAt(numbers[0] ?? 0), y: props.yAt(value) } : undefined;
        };
        return (
          <g style={{ color: colorOf(series) }}>
            <Show when={pieces().area}>
              <path class="page-chart-area" d={pieces().area} />
            </Show>
            <path class="page-chart-bridge" d={pieces().bridges} />
            <path class="page-chart-line" d={pieces().solid} />
            <Index each={pieces().alone}>
              {spot => <circle class="page-chart-dot" cx={spot().x} cy={spot().y} r={3.5} />}
            </Index>
            <Show when={activeSpot()}>
              {spot => <circle class="page-chart-dot" cx={spot().x} cy={spot().y} r={4.5} />}
            </Show>
          </g>
        );
      }}
    </For>
  );
}
