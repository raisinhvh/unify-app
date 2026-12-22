/** State in words plus its shape. Keyed by state, so a new state fades in where the old one was. */
import { Show, type JSX } from 'solid-js';
import type { CheckSummary } from '@engine/checks/types';
import { stateLabel } from './format';
import { StateIcon } from './StateIcon';

export function StateBadge(props: { item: CheckSummary }): JSX.Element {
  return (
    <span class={`ck-state ck-tone-${props.item.state}`}>
      <Show when={props.item.state} keyed>
        {state => (
          <span class="ck-state-swap">
            <StateIcon kind={state} size={12} />
            <span class="ck-state-text">{stateLabel(props.item)}</span>
          </span>
        )}
      </Show>
    </span>
  );
}
