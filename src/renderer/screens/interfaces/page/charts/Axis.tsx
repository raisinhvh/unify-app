/**
 * Axes, reference line and mark shapes of the page charts, as SVG.
 */
import { For, Show, type JSX } from 'solid-js';
import type { AxisLabel } from './text';

/** Space between the vertical axis labels and the plot. */
export const axisGap = 8;
/** Space above the horizontal axis labels. */
export const xAxisGap = 6;

/** Sharp hairlines: SVG lines sit between pixels otherwise. */
export function crisp(value: number): number {
  return Math.round(value) + 0.5;
}

export interface GridTick {
  y: number;
  text: string;
  zero: boolean;
}

export function YAxis(props: { ticks: readonly GridTick[]; left: number; right: number }): JSX.Element {
  return (
    <For each={props.ticks}>
      {tick => (
        <>
          <line
            class="page-chart-grid"
            classList={{ zero: tick.zero }}
            x1={props.left}
            x2={props.right}
            y1={crisp(tick.y)}
            y2={crisp(tick.y)}
          />
          <text class="page-chart-label number" x={props.left - axisGap} y={tick.y} dy="0.34em" text-anchor="end">{tick.text}</text>
        </>
      )}
    </For>
  );
}

export function XAxis(props: { labels: readonly AxisLabel[]; y: number; number?: boolean }): JSX.Element {
  return (
    <For each={props.labels}>
      {label => (
        <text class="page-chart-label" classList={{ number: props.number }} x={label.x} y={props.y} dy="0.34em" text-anchor="middle">
          {label.text}
        </text>
      )}
    </For>
  );
}

/** The value to reach: a dashed line with its name at the right end. */
export function TargetLine(props: { y: number | undefined; left: number; right: number; text: string; line: number }): JSX.Element {
  return (
    <Show when={props.y !== undefined}>
      <line class="page-chart-target" x1={props.left} x2={props.right} y1={crisp(props.y!)} y2={crisp(props.y!)} />
      <text
        class="page-chart-label halo"
        x={props.right}
        y={props.y! < props.line + 4 ? props.y! + props.line * 0.8 : props.y! - props.line * 0.6}
        dy="0.34em"
        text-anchor="end"
      >
        {props.text}
      </text>
    </Show>
  );
}

export type Shape = 'circle' | 'square' | 'diamond' | 'triangle' | 'cross' | 'wedge';

const shapes: readonly Shape[] = ['circle', 'square', 'diamond', 'triangle', 'cross', 'wedge'];

/** With more than three groups, colour alone is not enough to tell dots apart, so each group also has a shape. */
export function shapeOf(index: number, groups: number): Shape {
  return groups > 3 ? shapes[index] ?? 'circle' : 'circle';
}

/** Path of a mark around 0,0; the shapes look equally large, not equally wide. */
export function shapePath(shape: Shape, radius: number): string {
  const r = radius;
  switch (shape) {
    case 'square': {
      const half = r * 0.88;
      return `M${-half} ${-half}H${half}V${half}H${-half}Z`;
    }
    case 'diamond':
      return `M0 ${-r * 1.25}L${r * 1.25} 0L0 ${r * 1.25}L${-r * 1.25} 0Z`;
    case 'triangle':
      return `M0 ${-r * 1.2}L${r * 1.15} ${r * 0.85}H${-r * 1.15}Z`;
    case 'wedge':
      return `M0 ${r * 1.2}L${r * 1.15} ${-r * 0.85}H${-r * 1.15}Z`;
    case 'cross': {
      const arm = r * 1.15;
      const half = r * 0.42;
      return `M${-half} ${-arm}H${half}V${-half}H${arm}V${half}H${half}V${arm}H${-half}V${half}H${-arm}V${-half}H${-half}Z`;
    }
    default:
      return `M${-r} 0A${r} ${r} 0 1 0 ${r} 0A${r} ${r} 0 1 0 ${-r} 0Z`;
  }
}

/* Keys for legends and tooltips: what the mark looks like in the plot, in the text's line. */

export function LineKey(): JSX.Element {
  return <svg width="12" height="8" aria-hidden="true"><line x1="1" x2="11" y1="4" y2="4" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>;
}

export function BarKey(): JSX.Element {
  return <svg width="12" height="8" aria-hidden="true"><rect x="2" width="8" height="8" rx="2" fill="currentColor" /></svg>;
}

export function DotKey(props: { shape: Shape }): JSX.Element {
  return <svg width="12" height="10" viewBox="-6 -5 12 10" aria-hidden="true"><path d={shapePath(props.shape, 3.8)} fill="currentColor" /></svg>;
}
