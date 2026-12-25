/**
 * Bars side by side or stacked, growing from zero in either direction, rounded at the data end only.
 */
import { createMemo, Index, type JSX } from 'solid-js';
import type { GlideNumbers } from './glide';
import { colorOf, type PlotPoint } from './plot';
import type { Domain } from './scale';

const widestBar = 24;
const gap = 2;
const roundness = 4;
/** Share of its slot a group of bars fills. */
const fill = 0.76;

/** How far the stacks reach: positive values pile up, negative ones pile down. */
export function stackLimits(points: readonly PlotPoint[]): Domain {
  const limits = { min: 0, max: 0 };
  for (const point of points) {
    let up = 0;
    let down = 0;
    for (const value of point.values) {
      if (value === undefined) {
        continue;
      }
      if (value >= 0) {
        up += value;
      } else {
        down += value;
      }
    }
    limits.max = Math.max(limits.max, up);
    limits.min = Math.min(limits.min, down);
  }
  return limits;
}

/** A bar from `base` to `end`; `end` may lie above or below. */
function barPath(x: number, width: number, base: number, end: number, rounded: boolean): string {
  const height = Math.abs(end - base);
  const r = rounded ? Math.min(roundness, width / 2, height) : 0;
  const inward = end < base ? r : -r;
  return `M${x} ${base}V${end + inward}Q${x} ${end} ${x + r} ${end}H${x + width - r}Q${x + width} ${end} ${x + width} ${end + inward}V${base}Z`;
}

function lastIndexOf(values: GlideNumbers, matches: (value: number) => boolean): number {
  return values.reduce<number>((last, value, index) => (value !== undefined && matches(value) ? index : last), -1);
}

interface Bar {
  path: string;
  color: string;
}

export function BarMarks(props: {
  points: () => readonly GlideNumbers[];
  series: number;
  stacked: boolean;
  slot: number;
  xAt: (position: number) => number;
  yAt: (value: number) => number;
}): JSX.Element {
  const columns = () => (props.stacked ? 1 : props.series);
  const between = () => (props.slot / columns() < 6 ? Math.min(0.5, props.slot / columns() / 6) : gap);
  const width = createMemo(() => (
    Math.max(0.5, Math.min(widestBar, (props.slot * fill - between() * (columns() - 1)) / columns()))
  ));

  const sideBySide = (numbers: GlideNumbers, start: number): Bar[] => {
    const bars: Bar[] = [];
    numbers.slice(1).forEach((value, index) => {
      if (value !== undefined) {
        bars.push({
          path: barPath(start + index * (width() + between()), width(), props.yAt(0), props.yAt(value), true),
          color: colorOf(index),
        });
      }
    });
    return bars;
  };

  const stack = (numbers: GlideNumbers, start: number): Bar[] => {
    const values = numbers.slice(1);
    const totals = { up: 0, down: 0 };
    const lastUp = lastIndexOf(values, value => value > 0);
    const lastDown = lastIndexOf(values, value => value < 0);
    const bars: Bar[] = [];
    values.forEach((value, index) => {
      if (!value) {
        return;
      }
      const side = value > 0 ? 'up' : 'down';
      const base = totals[side];
      totals[side] += value;
      const from = props.yAt(base);
      const end = props.yAt(totals[side]);
      // The gap comes out of the piece further from zero, so the whole stack keeps its true height.
      const room = base ? Math.min(gap, Math.abs(end - from) / 2) : 0;
      bars.push({
        path: barPath(start, width(), end < from ? from - room : from + room, end, index === lastUp || index === lastDown),
        color: colorOf(index),
      });
    });
    return bars;
  };

  const barsOf = (numbers: GlideNumbers): Bar[] => {
    const total = width() * columns() + between() * (columns() - 1);
    const start = props.xAt(numbers[0] ?? 0) - total / 2;
    return props.stacked ? stack(numbers, start) : sideBySide(numbers, start);
  };

  return (
    <Index each={props.points()}>
      {numbers => (
        <Index each={barsOf(numbers())}>
          {bar => <path d={bar().path} fill={bar().color} />}
        </Index>
      )}
    </Index>
  );
}
