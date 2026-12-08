/** Row: two elements side by side (only the types in ROW_ELEMENT_TYPES; anything else is left out). */
import { For, Show, type JSX } from 'solid-js';
import { ROW_ELEMENT_TYPES, type WorkflowElement } from '@engine/workflows/types';
import { WorkflowElementView } from './ElementView';

export function WorkflowRow(props: { element: Extract<WorkflowElement, { type: 'row' }>; elapsed?: string }): JSX.Element {
  return (
    <div class="wf-row">
      <For each={props.element.items}>
        {item => (
          <div class="wf-row-cell">
            <Show when={item && ROW_ELEMENT_TYPES.includes(item.type)}>
              <WorkflowElementView element={item} elapsed={props.elapsed} />
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}
