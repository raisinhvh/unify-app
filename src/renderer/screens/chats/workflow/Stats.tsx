/** Stats: raised tiles (label + delta, value, optional 16 px trend sparkline); values ease to new numbers. */
import { For, Show, type JSX } from 'solid-js';
import type { WorkflowElement } from '@engine/workflows/types';
import { SpringNumber } from './shared';

type StatsElement = Extract<WorkflowElement, { type: 'stats' }>;

/** A 16 px line over `values`, scaled to their own range. */
export function Sparkline(props: { values: number[] }): JSX.Element {
  const path = () => {
    const values = props.values;
    if (values.length < 2) return '';
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min || 1;
    return values
      .map((value, index) => {
        const x = (index / (values.length - 1)) * 100;
        const y = 14 - ((value - min) / range) * 12;
        return `${index === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`;
      })
      .join(' ');
  };
  return (
    <svg class="wf-sparkline" viewBox="0 0 100 16" preserveAspectRatio="none" aria-hidden="true">
      <path d={path()} fill="none" stroke="currentColor" stroke-width="1" vector-effect="non-scaling-stroke" stroke-linejoin="round" />
    </svg>
  );
}

export function WorkflowStats(props: { element: StatsElement }): JSX.Element {
  return (
    <div class="wf-stats" style={{ 'grid-template-columns': `repeat(${Math.max(1, props.element.items.length)}, minmax(0, 1fr))` }}>
      <For each={props.element.items}>
        {stat => (
          <div class="wf-stat">
            <div class="wf-stat-top">
              <span class="wf-stat-label" title={stat.label}>{stat.label}</span>
              <Show when={stat.delta}>
                <span class="wf-stat-delta" classList={{ [`wf-delta-${stat.tone ?? 'neutral'}`]: true }}>{stat.delta}</span>
              </Show>
            </div>
            <span class="wf-stat-value" title={stat.value}>
              <SpringNumber text={stat.value} />
            </span>
            <Show when={(stat.trend?.length ?? 0) > 1}>
              <Sparkline values={stat.trend!} />
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}
