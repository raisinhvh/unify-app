/**
 * The auto Log: a 22 px toggle row (chevron, "Log", "N lines", then the last line while collapsed or Copy while
 * open). Open, it tails the lines in a dark well four lines tall that scrolls and sticks to the bottom; older
 * lines dim, error lines are red.
 */
import { createEffect, For, on, Show, type JSX } from 'solid-js';
import type { WorkflowRun } from '@engine/workflows/types';
import { Icon } from '../../../components';
import { Collapse, createSpring } from '../../../motion';
import { copyText } from './shared';

export function WorkflowLog(props: {
  run: WorkflowRun;
  open: boolean;
  onToggle: () => void;
  ref?: (element: HTMLDivElement) => void;
}): JSX.Element {
  let tail: HTMLDivElement | undefined;
  const lines = () => props.run.log;
  const last = () => lines()[lines().length - 1];
  const turn = createSpring(() => (props.open ? 90 : 0), 'indicator', { precision: 100 });
  const tone = (index: number) => {
    const fromEnd = lines().length - 1 - index;
    if (fromEnd === 0) return 'wf-log-newest';
    if (fromEnd < 3) return 'wf-log-recent';
    return 'wf-log-old';
  };

  createEffect(
    on(
      () => [props.open, lines().length, last()?.text] as const,
      () => {
        if (!tail || !props.open) return;
        const element = tail;
        const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
        if (nearBottom || element.scrollTop === 0) {
          queueMicrotask(() => (element.scrollTop = element.scrollHeight));
        }
      },
    ),
  );

  return (
    <div class="wf-log" ref={props.ref}>
      <div class="wf-log-toggle" onClick={() => props.onToggle()}>
        <Icon name="chevronRight" size={12} class="wf-log-chevron" style={{ transform: `rotate(${turn()}deg)` }} />
        <span class="wf-log-title">Log</span>
        <span class="wf-log-count">
          {props.run.logTotal} {props.run.logTotal === 1 ? 'line' : 'lines'}
        </span>
        <Show
          when={props.open}
          fallback={
            <span class="wf-log-last" classList={{ 'wf-log-error': !!last()?.error }} title={last()?.text}>
              {last()?.text}
            </span>
          }
        >
          <span class="wf-log-spacer" />
          <button
            type="button"
            class="wf-link"
            onClick={event => {
              event.stopPropagation();
              copyText(lines().map(line => line.text).join('\n'));
            }}
          >
            Copy
          </button>
        </Show>
      </div>
      <Collapse open={props.open}>
        <div class="wf-log-frame">
          <div class="wf-log-tail" ref={element => (tail = element)}>
            <For each={lines()}>
              {(line, index) => (
                <div class={`wf-log-line ${tone(index())}`} classList={{ 'wf-log-error': !!line.error }} title={line.text}>
                  {line.text}
                </div>
              )}
            </For>
          </div>
        </div>
      </Collapse>
    </div>
  );
}
