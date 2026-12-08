/**
 * Items: a work queue. A summary bar (done / total, failed share in red), then 26 px rows keyed by name that
 * reveal as they arrive; the active row has a mini bar. Six rows show, the rest scroll; "+N more" counts the
 * items the engine did not send.
 */
import { createMemo, Show, type JSX } from 'solid-js';
import type { WorkflowElement } from '@engine/workflows/types';
import { AnimatedList } from '../../../motion';
import { ProgressTrack } from './Progress';
import { SpringNumber, StateGlyph } from './shared';

type ItemsElement = Extract<WorkflowElement, { type: 'items' }>;

export function WorkflowItems(props: { element: ItemsElement }): JSX.Element {
  const total = () => props.element.total ?? props.element.items.length;
  const done = () => props.element.done ?? props.element.items.filter(item => item.state === 'done').length;
  const failed = createMemo(() => props.element.items.filter(item => item.state === 'failed').length);
  const more = () => Math.max(0, total() - props.element.items.length);
  return (
    <div class="wf-items">
      <div class="wf-progress">
        <div class="wf-progress-top">
          <span class="wf-progress-label" title={props.element.summary}>{props.element.summary ?? 'Items'}</span>
          <span class="wf-progress-value">
            <SpringNumber text={`${done()}`} /> / {total()} done
          </span>
        </div>
        <ProgressTrack fraction={total() ? done() / total() : 0} failed={total() ? failed() / total() : 0} />
      </div>
      <div class="wf-items-list">
        <AnimatedList each={props.element.items} key={item => item.name}>
          {item => (
            <div class="wf-item" classList={{ [`wf-state-${item().state}`]: true }}>
              <StateGlyph state={item().state} />
              <span class="wf-item-name" title={item().name}>{item().name}</span>
              <Show when={item().state === 'active' && item().progress !== undefined}>
                <ProgressTrack class="wf-mini-track" fraction={item().progress ?? 0} />
              </Show>
              <Show when={item().value || (item().state === 'active' && item().progress !== undefined)}>
                <span class="wf-item-value">
                  <SpringNumber text={item().value ?? `${Math.round((item().progress ?? 0) * 100)}%`} />
                </span>
              </Show>
            </div>
          )}
        </AnimatedList>
      </div>
      <Show when={more()}>
        <span class="wf-more">+{more()} more</span>
      </Show>
    </div>
  );
}
