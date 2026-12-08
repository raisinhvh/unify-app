/**
 * Progress: label and value on top, a 4 px track below. Determinate bars spring to their value; no value slides
 * an indeterminate segment; `segments` draws one track per stage with stage labels; rate/eta and the run's
 * elapsed time make the meta row.
 */
import { For, Show, type JSX } from 'solid-js';
import type { WorkflowElement } from '@engine/workflows/types';
import { createSpring } from '../../../motion';
import { SpringNumber } from './shared';

type ProgressElement = Extract<WorkflowElement, { type: 'progress' }>;

/** A 4 px track whose fill springs to `fraction` (0..1); `failed` (0..1) paints a red tail after it. */
export function ProgressTrack(props: { fraction: number; failed?: number; class?: string }): JSX.Element {
  const fill = createSpring(() => Math.max(0, Math.min(1, props.fraction)), 'panel', { precision: 0.001 });
  const failed = createSpring(() => Math.max(0, Math.min(1, props.failed ?? 0)), 'panel', { precision: 0.001 });
  return (
    <div class={props.class ? `wf-track ${props.class}` : 'wf-track'}>
      <div class="wf-track-fill" style={{ width: `${fill() * 100}%` }} />
      <Show when={(props.failed ?? 0) > 0 || failed() > 0.001}>
        <div class="wf-track-failed" style={{ left: `${fill() * 100}%`, width: `${failed() * 100}%` }} />
      </Show>
    </div>
  );
}

function valueText(element: ProgressElement): string {
  if (element.value === undefined) {
    return '';
  }
  if (element.max !== undefined) {
    return `${element.value} / ${element.max}`;
  }
  return `${Math.round(element.value * 100)}%`;
}

export function WorkflowProgress(props: { element: ProgressElement; elapsed?: string }): JSX.Element {
  const fraction = () => {
    const value = props.element.value ?? 0;
    return props.element.max ? value / props.element.max : value;
  };
  const meta = () => [props.element.rate, props.element.eta ? `${props.element.eta} left` : undefined].filter(Boolean).join(' · ');
  return (
    <div class="wf-progress">
      <div class="wf-progress-top">
        <span class="wf-progress-label" title={props.element.label}>{props.element.label}</span>
        <Show when={props.element.value !== undefined}>
          <span class="wf-progress-value"><SpringNumber text={valueText(props.element)} /></span>
        </Show>
      </div>
      <Show
        when={props.element.segments?.length}
        fallback={
          <Show when={props.element.value !== undefined} fallback={<div class="wf-track wf-track-indeterminate"><div class="wf-track-sweep" /></div>}>
            <ProgressTrack fraction={fraction()} />
          </Show>
        }
      >
        <div class="wf-segments">
          <For each={props.element.segments}>
            {segment => (
              <div class="wf-segment" classList={{ [`wf-state-${segment.state}`]: true }}>
                <ProgressTrack
                  fraction={segment.state === 'done' ? 1 : segment.state === 'active' ? (props.element.value !== undefined ? fraction() : 0.5) : 0}
                  failed={segment.state === 'failed' ? 1 : 0}
                />
                <span class="wf-segment-label" title={segment.label}>{segment.label}</span>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={meta()}>
        <div class="wf-progress-meta">
          <span class="wf-truncate">{meta()}</span>
          <Show when={props.elapsed}>
            <span>{props.elapsed} elapsed</span>
          </Show>
        </div>
      </Show>
    </div>
  );
}
