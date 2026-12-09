/**
 * <Slider value={v()} min={0} max={100} step={1} onInput={setV} onCommit={save} label="Speed" />
 * A flat 4px track with the accent fill and a 12px thumb, on a 20px tall hit area.
 *
 * Direct manipulation: while dragging, the thumb is pinned under the pointer (pointer capture, no trailing spring)
 * and `onInput` fires on every move with the step-snapped value. A press on the track glides the thumb to the
 * pressed point on the Indicator spring and keeps following the pointer from there. Keyboard: arrows step,
 * PageUp/PageDown move a tenth of the range, Home/End go to the ends; each key press is also a commit.
 * The thumb grows a little while pressed (Button spring). Position and size are written straight to the DOM from
 * the springs (compositor-only transforms), so dragging inside a long timeline never re-renders anything else.
 * Reduced motion: the thumb jumps, no press growth.
 *
 * Styles are inline (theme tokens) so the primitive carries no stylesheet of its own.
 */
import { createEffect, createSignal, on, onCleanup, onMount, type JSX } from 'solid-js';
import { driveSpring, prefersReducedMotion, useSpring } from '../motion';

export interface SliderProps {
  value: number;
  min: number;
  max: number;
  /** Defaults to (max − min) / 100. */
  step?: number;
  /** Every change while dragging or typing keys (already clamped and snapped). */
  onInput: (value: number) => void;
  /** The final value of a gesture: pointer release, or each keyboard step. */
  onCommit?: (value: number) => void;
  /** True while the pointer holds the thumb; callers keep incoming updates off a control being dragged. */
  onActiveChange?: (active: boolean) => void;
  label?: string;
  /** Spoken value (e.g. with its unit); defaults to the number. */
  valueText?: string;
  disabled?: boolean;
}

/** Thumb diameter, px; the thumb rail is the track minus this so the thumb never leaves the track. */
const thumbSize = 12;
/** Scale of the thumb while pressed. */
const pressedScale = 1.25;

/** Decimal places of a step, so 0.1 + 0.2 snaps to 0.3 and not 0.30000000000000004. */
export function stepDecimals(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0;
  const text = String(step);
  const exponent = /e-(\d+)$/.exec(text);
  if (exponent) return Number(exponent[1]);
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : Math.min(10, text.length - dot - 1);
}

/** Clamps to [min, max] and snaps to the step grid that starts at min. */
export function snapToStep(value: number, min: number, max: number, step: number): number {
  const clamped = Math.max(min, Math.min(max, value));
  if (!(step > 0)) return clamped;
  const snapped = min + Math.round((clamped - min) / step) * step;
  return Number(Math.max(min, Math.min(max, snapped)).toFixed(stepDecimals(step)));
}

export function Slider(props: SliderProps): JSX.Element {
  let root!: HTMLDivElement;
  let fill!: HTMLSpanElement;
  let thumbRail!: HTMLSpanElement;
  let thumb!: HTMLSpanElement;
  const [dragging, setDragging] = createSignal(false);
  const [focused, setFocused] = createSignal(false);

  const step = () => (props.step && props.step > 0 ? props.step : (props.max - props.min) / 100);
  const fraction = (value: number) => {
    const range = props.max - props.min;
    if (!(range > 0)) return 0;
    return Math.max(0, Math.min(1, (value - props.min) / range));
  };

  const position = useSpring(fraction(props.value), 'indicator', 1);
  const grow = useSpring(1, 'button', 1);
  /** Track box captured on press; read once per gesture, never per frame. */
  let trackLeft = 0;
  let trackWidth = 1;
  /** Last value sent by this gesture, so a move that snaps to the same step sends nothing. */
  let lastSent: number | undefined;

  const paint = (at: number) => {
    const clamped = Math.max(0, Math.min(1, at));
    fill.style.transform = `scaleX(${clamped})`;
    thumbRail.style.transform = `translateX(${clamped * 100}%)`;
  };

  onMount(() => {
    paint(position.value);
    const stopPosition = position.onChange(value => paint(value));
    const stopGrow = grow.onChange(value => {
      thumb.style.transform = `scale(${value})`;
    });
    onCleanup(() => {
      stopPosition();
      stopGrow();
    });
  });

  // External value changes (keyboard, another device, a reset) glide; drags write the position directly.
  createEffect(on(() => [props.value, props.min, props.max] as const, ([value]) => {
    if (dragging()) return;
    driveSpring(position, fraction(value), 'indicator');
  }, { defer: true }));

  const valueAt = (clientX: number) => {
    const at = (clientX - trackLeft - thumbSize / 2) / Math.max(1, trackWidth - thumbSize);
    return snapToStep(props.min + at * (props.max - props.min), props.min, props.max, step());
  };

  const emit = (value: number) => {
    if (value === lastSent) return;
    lastSent = value;
    props.onInput(value);
  };

  const press = (event: PointerEvent) => {
    if (event.button !== 0 || props.disabled) return;
    event.preventDefault();
    root.focus({ preventScroll: true });
    const box = root.getBoundingClientRect();
    trackLeft = box.left;
    trackWidth = box.width;
    root.setPointerCapture(event.pointerId);
    setDragging(true);
    props.onActiveChange?.(true);
    lastSent = props.value;
    if (!prefersReducedMotion()) grow.set(pressedScale, 'button');
    const value = valueAt(event.clientX);
    // The press itself glides to the point (a visible jump would read as a glitch); moves after it track directly.
    driveSpring(position, fraction(value), 'indicator');
    emit(value);
  };

  const move = (event: PointerEvent) => {
    if (!dragging()) return;
    const value = valueAt(event.clientX);
    const target = fraction(value);
    // Still gliding from the press: keep retargeting the spring so it lands under the pointer without a jump.
    if (position.moving) position.set(target, 'indicator');
    else position.jump(target);
    emit(value);
  };

  const release = (event: PointerEvent) => {
    if (!dragging()) return;
    if (root.hasPointerCapture(event.pointerId)) root.releasePointerCapture(event.pointerId);
    setDragging(false);
    driveSpring(grow, 1, 'button');
    props.onActiveChange?.(false);
    props.onCommit?.(lastSent ?? props.value);
    lastSent = undefined;
  };

  const keyDown = (event: KeyboardEvent) => {
    if (props.disabled) return;
    const range = props.max - props.min;
    const page = Math.max(step(), range / 10);
    let next: number | undefined;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        next = props.value + step();
        break;
      case 'ArrowLeft':
      case 'ArrowDown':
        next = props.value - step();
        break;
      case 'PageUp':
        next = props.value + page;
        break;
      case 'PageDown':
        next = props.value - page;
        break;
      case 'Home':
        next = props.min;
        break;
      case 'End':
        next = props.max;
        break;
      default:
        return;
    }
    event.preventDefault();
    const snapped = snapToStep(next, props.min, props.max, step());
    if (snapped === props.value) return;
    props.onInput(snapped);
    props.onCommit?.(snapped);
  };

  return (
    <div
      ref={root}
      class="slider"
      role="slider"
      tabIndex={props.disabled ? -1 : 0}
      aria-label={props.label}
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      aria-valuenow={props.value}
      aria-valuetext={props.valueText}
      aria-disabled={props.disabled || undefined}
      onPointerDown={press}
      onPointerMove={move}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onKeyDown={keyDown}
      onFocus={() => setFocused(root.matches(':focus-visible'))}
      onBlur={() => setFocused(false)}
      style={{
        position: 'relative',
        display: 'block',
        width: '100%',
        'min-width': '64px',
        height: '20px',
        'touch-action': 'none',
        cursor: props.disabled ? 'default' : 'pointer',
        opacity: props.disabled ? 0.45 : 1,
        outline: 'none',
      }}
    >
      <span
        aria-hidden="true"
        style={{
          position: 'absolute',
          left: '0',
          right: '0',
          top: '8px',
          height: '4px',
          overflow: 'hidden',
          'border-radius': 'var(--radius-round)',
          background: 'var(--border)',
        }}
      >
        <span
          ref={fill}
          style={{
            position: 'absolute',
            inset: '0',
            background: 'var(--accent)',
            'transform-origin': 'left center',
            transform: 'scaleX(0)',
          }}
        />
      </span>
      <span
        ref={thumbRail}
        aria-hidden="true"
        style={{
          position: 'absolute',
          left: '0',
          top: '4px',
          width: `calc(100% - ${thumbSize}px)`,
          height: `${thumbSize}px`,
          'pointer-events': 'none',
        }}
      >
        <span
          ref={thumb}
          style={{
            position: 'absolute',
            left: '0',
            top: '0',
            width: `${thumbSize}px`,
            height: `${thumbSize}px`,
            'border-radius': 'var(--radius-round)',
            background: 'var(--text)',
            'box-shadow': focused() && !dragging()
              ? '0 0 0 2px var(--surface), 0 0 0 3px var(--text3)'
              : '0 0 0 2px var(--surface)',
          }}
        />
      </span>
    </div>
  );
}
