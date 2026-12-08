/**
 * Compare: before and after. `side` puts two wells next to each other; `slider` (default) stacks them in one well
 * with a draggable divider (pointer events) that reveals the before image on its left.
 */
import { createSignal, Show, type JSX } from 'solid-js';
import type { WorkflowElement } from '@engine/workflows/types';

type CompareElement = Extract<WorkflowElement, { type: 'compare' }>;

function Slider(props: { element: CompareElement }): JSX.Element {
  const [split, setSplit] = createSignal(0.5);
  const [dragging, setDragging] = createSignal(false);
  const startDrag = (event: PointerEvent) => {
    const well = event.currentTarget as HTMLElement;
    const place = (clientX: number) => {
      const rect = well.getBoundingClientRect();
      setSplit(Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)));
    };
    well.setPointerCapture(event.pointerId);
    setDragging(true);
    place(event.clientX);
    const move = (moveEvent: PointerEvent) => place(moveEvent.clientX);
    const up = () => {
      setDragging(false);
      well.removeEventListener('pointermove', move);
      well.removeEventListener('pointerup', up);
      well.removeEventListener('pointercancel', up);
    };
    well.addEventListener('pointermove', move);
    well.addEventListener('pointerup', up);
    well.addEventListener('pointercancel', up);
  };
  return (
    <div class="wf-well wf-preview-well wf-compare-slider" classList={{ dragging: dragging() }} onPointerDown={startDrag}>
      <img class="wf-preview-image" src={props.element.after.file} alt={props.element.after.name} draggable={false} />
      <img
        class="wf-preview-image"
        src={props.element.before.file}
        alt={props.element.before.name}
        draggable={false}
        style={{ 'clip-path': `inset(0 ${(1 - split()) * 100}% 0 0)` }}
      />
      <div class="wf-compare-divider" style={{ left: `${split() * 100}%` }}>
        <span class="wf-compare-knob">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M4.5 3L1.5 6L4.5 9M7.5 3L10.5 6L7.5 9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </span>
      </div>
      <span class="wf-chip wf-compare-chip">{props.element.beforeLabel ?? 'Before'}</span>
      <span class="wf-chip wf-compare-chip wf-compare-chip-after">{props.element.afterLabel ?? 'After'}</span>
    </div>
  );
}

function Side(props: { element: CompareElement }): JSX.Element {
  return (
    <div class="wf-compare-side">
      <div class="wf-well wf-preview-well">
        <img class="wf-preview-image" src={props.element.before.file} alt={props.element.before.name} draggable={false} />
        <span class="wf-chip wf-compare-chip">{props.element.beforeLabel ?? 'Before'}</span>
      </div>
      <div class="wf-well wf-preview-well">
        <img class="wf-preview-image" src={props.element.after.file} alt={props.element.after.name} draggable={false} />
        <span class="wf-chip wf-compare-chip">{props.element.afterLabel ?? 'After'}</span>
      </div>
    </div>
  );
}

export function WorkflowCompare(props: { element: CompareElement }): JSX.Element {
  return (
    <div class="wf-preview">
      <Show when={props.element.mode === 'side'} fallback={<Slider element={props.element} />}>
        <Side element={props.element} />
      </Show>
      <Show when={props.element.caption}>
        <div class="wf-caption-row">
          <span class="wf-caption-name" title={props.element.caption}>{props.element.caption}</span>
        </div>
      </Show>
    </div>
  );
}
