/**
 * Something new on the screen: it fades in while it slides the last few px to its place, at its full size. The styles
 * are cleared when it has arrived, so its offsets are plain ones for the gliding highlights (glide.ts).
 */
import { onMount, splitProps, type JSX } from 'solid-js';
import { useSpring } from './createSpring';
import { prefersReducedMotion } from './reducedMotion';

export interface ArriveProps extends JSX.HTMLAttributes<HTMLDivElement> {
  /** Where it slides from, in px. */
  fromX?: number;
  fromY?: number;
  'data-flip'?: string;
}

export function Arrive(props: ArriveProps): JSX.Element {
  const [local, rest] = splitProps(props, ['fromX', 'fromY', 'ref', 'children']);
  let element!: HTMLDivElement;
  const progress = useSpring(0, 'sheet');
  progress.onChange(value => {
    const rest = 1 - value;
    element.style.opacity = value >= 1 ? '' : String(Math.max(0, value));
    element.style.transform = value >= 1 || prefersReducedMotion()
      ? ''
      : `translate(${rest * (local.fromX ?? 0)}px, ${rest * (local.fromY ?? 6)}px)`;
  });
  onMount(() => progress.set(1));
  return (
    <div
      {...rest}
      ref={node => {
        element = node;
        node.style.opacity = '0';
        if (typeof local.ref === 'function') (local.ref as (node: HTMLDivElement) => void)(node);
      }}
    >
      {local.children}
    </div>
  );
}
