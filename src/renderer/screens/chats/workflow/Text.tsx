/** Text: body 12/18, clamped to 3 lines (the full text is in the tooltip). */
import type { JSX } from 'solid-js';
import type { WorkflowElement } from '@engine/workflows/types';

export function WorkflowText(props: { element: Extract<WorkflowElement, { type: 'text' }> }): JSX.Element {
  return (
    <p class="wf-text" title={props.element.text}>
      {props.element.text}
    </p>
  );
}
