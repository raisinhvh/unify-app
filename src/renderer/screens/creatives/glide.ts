/**
 * One highlight that glides between items instead of blinking from one to the next.
 *
 *   const glide = createGlide(() => elements.get(selected()));
 *   <div style="position: relative"><div ref={glide.ref} class="…" />{items}</div>
 *
 * The block is placed with offsets, so it must share its offset parent with the items.
 */
import { createEffect, on, onCleanup, type Accessor } from 'solid-js';
import { driveSpring, useSpring } from '../../motion/createSpring';

export function createGlide(target: Accessor<HTMLElement | undefined>): { ref: (element: HTMLElement) => void } {
  const left = useSpring(0, 'indicator', 100);
  const top = useSpring(0, 'indicator', 100);
  const width = useSpring(0, 'indicator', 100);
  const height = useSpring(0, 'indicator', 100);
  const opacity = useSpring(0, 'control', 1);
  let block: HTMLElement | undefined;
  let placed: HTMLElement | undefined;

  const paint = () => {
    if (!block) return;
    block.style.transform = `translate(${left.value}px, ${top.value}px)`;
    block.style.width = `${Math.max(0, width.value)}px`;
    block.style.height = `${Math.max(0, height.value)}px`;
    block.style.opacity = String(Math.max(0, Math.min(1, opacity.value)));
  };
  for (const spring of [left, top, width, height, opacity]) spring.onChange(paint);

  const place = (glides: boolean) => {
    const element = target();
    if (!element?.isConnected) {
      placed = undefined;
      opacity.set(0, 'control');
      return;
    }
    const box = [element.offsetLeft, element.offsetTop, element.offsetWidth, element.offsetHeight];
    [left, top, width, height].forEach((spring, index) => {
      if (glides && placed) driveSpring(spring, box[index], 'indicator');
      else spring.jump(box[index]);
    });
    placed = element;
    opacity.set(1, 'control');
  };

  // Items that change size or move (a longer status line, a card added above) carry the highlight with them at once.
  const observer = new ResizeObserver(() => {
    place([left, top, width, height].some(spring => spring.moving));
  });
  onCleanup(() => observer.disconnect());

  createEffect(on(target, element => {
    observer.disconnect();
    if (block?.parentElement) observer.observe(block.parentElement);
    if (element) observer.observe(element);
    queueMicrotask(() => place(true));
  }));

  return {
    ref: element => {
      block = element;
      paint();
    },
  };
}
