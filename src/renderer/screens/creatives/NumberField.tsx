/**
 * A number to type. Arrow up and down step it (Shift steps ten times as far), Escape takes the typing back. With
 * `letter` it has a small label in front that can be pulled sideways, as in other editors.
 */
import { createEffect, createSignal, on, type JSX } from 'solid-js';

/** Pointer px per step while pulling the label. */
const pullDistance = 2;

export interface NumberFieldProps {
  label: string;
  value: number;
  /** Shown and typed as value x scale, so 0.5 can read 50. */
  scale?: number;
  decimals?: number;
  step?: number;
  min?: number;
  max?: number;
  unit?: string;
  letter?: string;
  title?: string;
  /** While the label is pulled. */
  onPull?: (value: number) => void;
  onPullEnd?: () => void;
  onCommit: (value: number) => void;
}

export function NumberField(props: NumberFieldProps): JSX.Element {
  const scale = () => props.scale ?? 1;
  const format = (value: number): string => {
    const rounded = Number((value * scale()).toFixed(props.decimals ?? 0));
    // No "-0".
    return `${rounded === 0 ? 0 : rounded}${props.unit ?? ''}`;
  };
  const [text, setText] = createSignal(format(props.value));
  const [editing, setEditing] = createSignal(false);
  createEffect(on(() => format(props.value), next => {
    if (!editing()) setText(next);
  }));

  const clamp = (value: number) => Math.max(props.min ?? -Infinity, Math.min(props.max ?? Infinity, value));
  const typed = (): number | undefined => {
    const value = Number.parseFloat(text().replace(',', '.'));
    return Number.isFinite(value) ? clamp(value / scale()) : undefined;
  };
  const send = () => {
    const value = typed();
    if (value !== undefined && text() !== format(props.value)) props.onCommit(value);
  };

  let pull: { x: number; value: number; moved: boolean } | undefined;
  const step = () => props.step ?? 1 / scale();

  return (
    <label class="creative-number type-label" classList={{ lettered: !!props.letter }} title={props.title}>
      <span
        class="creative-number-letter"
        hidden={!props.letter}
        onPointerDown={event => {
          if (event.button !== 0 || !props.onPull) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          pull = { x: event.clientX, value: props.value, moved: false };
        }}
        onPointerMove={event => {
          if (!pull) return;
          const steps = Math.round((event.clientX - pull.x) / pullDistance);
          if (!steps && !pull.moved) return;
          pull.moved = true;
          props.onPull!(clamp(pull.value + steps * step() * (event.shiftKey ? 10 : 1)));
        }}
        onPointerUp={() => {
          if (pull?.moved) props.onPullEnd?.();
          pull = undefined;
        }}
        onPointerCancel={() => {
          if (pull?.moved) props.onPullEnd?.();
          pull = undefined;
        }}
      >
        {props.letter}
      </span>
      <input
        type="text"
        inputmode="decimal"
        spellcheck={false}
        aria-label={props.label}
        value={text()}
        onFocus={event => {
          setEditing(true);
          const input = event.currentTarget;
          queueMicrotask(() => input.select());
        }}
        onInput={event => setText(event.currentTarget.value)}
        onBlur={() => {
          send();
          setEditing(false);
          setText(format(props.value));
        }}
        onKeyDown={event => {
          const input = event.currentTarget;
          if (event.key === 'Enter') input.blur();
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setText(format(props.value));
            input.blur();
          }
          const direction = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0;
          if (!direction) return;
          event.preventDefault();
          const next = clamp((typed() ?? props.value) + direction * step() * (event.shiftKey ? 10 : 1));
          setText(format(next));
          props.onCommit(next);
        }}
      />
    </label>
  );
}
