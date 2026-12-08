/**
 * Chart: 1-3 line series in a 96 px plot (SVG). Legends with each series' latest value top-right, a dashed
 * green target line, a dot on the current value, start and end labels below. The x extent and the y range
 * spring, so appended points glide in instead of the whole chart jumping.
 */
import { createMemo, For, Show, type JSX } from 'solid-js';
import type { WorkflowElement } from '@engine/workflows/types';
import { createSpring } from '../../../motion';

type ChartElement = Extract<WorkflowElement, { type: 'chart' }>;

const seriesClasses = ['wf-series-1', 'wf-series-2', 'wf-series-3'];
const plotHeight = 96;
const plotWidth = 1000;
const inset = 6;

function formatValue(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return '';
  const magnitude = Math.abs(value);
  if (magnitude >= 1000) return Math.round(value).toLocaleString('en-US');
  if (magnitude >= 100) return value.toFixed(0);
  if (magnitude >= 10) return value.toFixed(1);
  if (magnitude >= 1) return value.toFixed(2);
  return value.toFixed(3);
}

export function WorkflowChart(props: { element: ChartElement }): JSX.Element {
  const series = () => props.element.series.slice(0, 3);
  const range = createMemo(() => {
    const values = series().flatMap(line => line.points);
    if (props.element.target !== undefined) values.push(props.element.target);
    if (!values.length) return { min: 0, max: 1 };
    const min = Math.min(...values);
    const max = Math.max(...values);
    const pad = (max - min || Math.abs(max) || 1) * 0.08;
    return { min: min - pad, max: max + pad };
  });
  const count = createMemo(() => Math.max(2, ...series().map(line => line.points.length)));
  const springMin = createSpring(() => range().min, 'panel', { precision: Math.max(0.0001, (range().max - range().min) / 100) });
  const springMax = createSpring(() => range().max, 'panel', { precision: Math.max(0.0001, (range().max - range().min) / 100) });
  const springCount = createSpring(() => count() - 1, 'panel', { precision: 10 });

  const x = (index: number) => (index / Math.max(1, springCount())) * plotWidth;
  const y = (value: number) => {
    const span = springMax() - springMin() || 1;
    return inset + (1 - (value - springMin()) / span) * (plotHeight - inset * 2);
  };
  const linePath = (points: number[]) =>
    points.map((value, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(1)} ${y(value).toFixed(2)}`).join(' ');
  const areaPath = (points: number[]) =>
    points.length > 1 ? `${linePath(points)} L${x(points.length - 1).toFixed(1)} ${plotHeight} L0 ${plotHeight} Z` : '';

  const primary = () => series()[0]?.points ?? [];
  const dot = () => {
    const points = primary();
    if (!points.length) return undefined;
    return { left: (x(points.length - 1) / plotWidth) * 100, top: y(points[points.length - 1]) };
  };
  const gradientId = `wf-chart-${Math.random().toString(36).slice(2, 8)}`;
  const unit = () => (props.element.unit ? ` ${props.element.unit}` : '');

  return (
    <div class="wf-chart">
      <div class="wf-label-row">
        <span class="wf-label wf-truncate">{props.element.label}</span>
        <span class="wf-legends">
          <For each={series()}>
            {(line, index) => (
              <span class="wf-legend">
                <span class={`wf-legend-swatch ${seriesClasses[index()]}`} />
                <span class="wf-legend-name">{line.name}</span>
                <span class="wf-legend-value">{formatValue(line.points[line.points.length - 1])}{unit()}</span>
              </span>
            )}
          </For>
          <Show when={props.element.value}>
            <span class="wf-legend-value">{props.element.value}</span>
          </Show>
        </span>
      </div>
      <div class="wf-plot">
        <svg viewBox={`0 0 ${plotWidth} ${plotHeight}`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stop-color="var(--accent)" stop-opacity="0.14" />
              <stop offset="1" stop-color="var(--accent)" stop-opacity="0" />
            </linearGradient>
          </defs>
          <path d={areaPath(primary())} fill={`url(#${gradientId})`} />
          <line class="wf-plot-baseline" x1="0" x2={plotWidth} y1={plotHeight - 0.5} y2={plotHeight - 0.5} vector-effect="non-scaling-stroke" />
          <Show when={props.element.target !== undefined}>
            <line
              class="wf-plot-target"
              x1="0"
              x2={plotWidth}
              y1={y(props.element.target!)}
              y2={y(props.element.target!)}
              vector-effect="non-scaling-stroke"
            />
          </Show>
          <For each={series()}>
            {(line, index) => (
              <path
                class={`wf-plot-line ${seriesClasses[index()]}`}
                d={linePath(line.points)}
                vector-effect="non-scaling-stroke"
              />
            )}
          </For>
        </svg>
        <Show when={dot()}>
          <span class="wf-plot-dot" style={{ left: `${dot()!.left}%`, top: `${dot()!.top}px` }} />
        </Show>
      </div>
      <div class="wf-axis">
        <span>step 0</span>
        <span>step {(count() - 1).toLocaleString('en-US')}</span>
      </div>
    </div>
  );
}
