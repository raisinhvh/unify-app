/** Steps: 20 px rows (glyph, label, meta on the right), one level of sub-steps behind a guide line. */
import { For, Show, type JSX } from 'solid-js';
import type { WorkflowElement, WorkflowStep } from '@engine/workflows/types';
import { StateGlyph } from './shared';

type StepsElement = Extract<WorkflowElement, { type: 'steps' }>;

function StepRow(props: { step: Omit<WorkflowStep, 'children'>; sub?: boolean }): JSX.Element {
  return (
    <div class="wf-step" classList={{ [`wf-state-${props.step.state}`]: true, 'wf-step-sub': !!props.sub }}>
      <StateGlyph state={props.step.state} />
      <span class="wf-step-label" title={props.step.label}>{props.step.label}</span>
      <Show when={props.step.detail}>
        <span class="wf-step-detail">{props.step.detail}</span>
      </Show>
    </div>
  );
}

export function WorkflowSteps(props: { element: StepsElement }): JSX.Element {
  return (
    <div class="wf-steps">
      <For each={props.element.items}>
        {step => (
          <>
            <StepRow step={step} />
            <Show when={step.children?.length}>
              <div class="wf-substeps">
                <For each={step.children}>{child => <StepRow step={child} sub />}</For>
              </div>
            </Show>
          </>
        )}
      </For>
    </div>
  );
}
