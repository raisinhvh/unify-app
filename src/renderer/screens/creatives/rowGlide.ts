/**
 * A highlight behind the rows of the layer list. The rows move by themselves (one opens, another is dragged), so the
 * block is placed from where its row is right now, plus what is left of the way from the row it came from.
 */
import { createEffect, on, onCleanup, type Accessor } from 'solid-js';
import { driveSpring, useSpring } from '../../motion/createSpring';
import type { SpringToken } from '../../motion/tokens';

const travel: SpringToken = { period: 0.3, damping: 1 };
/** Frames without any movement before it stops looking. */
const restFrames = 20;

export function createRowGlide(list: () => HTMLElement, target: Accessor<HTMLElement | undefined>): (element: HTMLElement) => void {
  const away = useSpring(0, travel, 100);
  const opacity = useSpring(0, 'control', 1);
  let block: HTMLElement | undefined;
  let row: HTMLElement | undefined;
  let offset = 0;
  let painted: number | undefined;
  let quiet = 0;
  let frame = 0;

  const topOf = (element: HTMLElement) => element.getBoundingClientRect().top - list().getBoundingClientRect().top;

  const paint = () => {
    frame = 0;
    if (!block) return;
    if (row?.isConnected) {
      const top = topOf(row) + offset * away.value;
      quiet = painted !== undefined && Math.abs(top - painted) < 0.05 ? quiet + 1 : 0;
      painted = top;
      block.style.transform = `translateY(${top}px)`;
      block.style.height = `${row.offsetHeight}px`;
    }
    block.style.opacity = String(Math.max(0, Math.min(1, opacity.value)));
    if (quiet < restFrames || away.moving || opacity.moving) look();
  };
  const look = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const wake = () => {
    quiet = 0;
    look();
  };
  opacity.onChange(wake);

  const observer = new ResizeObserver(wake);
  onCleanup(() => {
    observer.disconnect();
    cancelAnimationFrame(frame);
  });

  createEffect(on(target, next => {
    if (!next) {
      opacity.set(0, 'control');
      wake();
      return;
    }
    if (opacity.value > 0.1 && painted !== undefined) {
      offset = painted - topOf(next);
      away.jump(1);
      driveSpring(away, 0, travel);
    } else {
      away.jump(0);
    }
    row = next;
    opacity.set(1, 'control');
    wake();
  }));

  return element => {
    block = element;
    block.style.opacity = '0';
    queueMicrotask(() => observer.observe(list()));
  };
}
