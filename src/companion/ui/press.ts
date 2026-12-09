/**
 * Touch rows: a press highlight while the finger is down, tap to open, hold to act (long-press opens the action
 * sheet instead of swipe actions). Moving the finger more than 8px is a scroll and cancels both.
 *
 *   <div ref={element => rowPress(element, { onTap, onLongPress })} />
 */
import { onCleanup } from 'solid-js';

const longPressDelay = 480;
const moveTolerance = 8;

export interface RowPressOptions {
  onTap: () => void;
  onLongPress?: () => void;
}

export function rowPress(element: HTMLElement, options: RowPressOptions): void {
  let start: { x: number; y: number } | undefined;
  let timer: number | undefined;
  let held = false;

  const reset = () => {
    window.clearTimeout(timer);
    timer = undefined;
    start = undefined;
    element.classList.remove('pressed');
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    // Ignore presses on controls nested inside the row; closest() also matches the row itself (rows are buttons).
    const control = (event.target as Element).closest('button, a, input, textarea');
    if (control && control !== element) return;
    start = { x: event.clientX, y: event.clientY };
    held = false;
    element.classList.add('pressed');
    if (options.onLongPress) {
      timer = window.setTimeout(() => {
        held = true;
        element.classList.remove('pressed');
        navigator.vibrate?.(8);
        options.onLongPress!();
      }, longPressDelay);
    }
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!start) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > moveTolerance) reset();
  };
  const onPointerUp = () => {
    if (!start) return;
    const tap = !held;
    reset();
    if (tap) options.onTap();
  };
  const onContextMenu = (event: Event) => {
    if (options.onLongPress) event.preventDefault();
  };

  element.addEventListener('pointerdown', onPointerDown);
  element.addEventListener('pointermove', onPointerMove);
  element.addEventListener('pointerup', onPointerUp);
  element.addEventListener('pointercancel', reset);
  element.addEventListener('pointerleave', reset);
  element.addEventListener('contextmenu', onContextMenu);
  onCleanup(() => {
    reset();
    element.removeEventListener('pointerdown', onPointerDown);
    element.removeEventListener('pointermove', onPointerMove);
    element.removeEventListener('pointerup', onPointerUp);
    element.removeEventListener('pointercancel', reset);
    element.removeEventListener('pointerleave', reset);
    element.removeEventListener('contextmenu', onContextMenu);
  });
}
