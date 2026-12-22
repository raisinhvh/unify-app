/** Fades and lifts a page in as it opens (reduced motion: it only fades). */
import { createSignal, onMount, type JSX } from 'solid-js';
import { createSpring } from '../../motion';

export function Entrance(props: { class?: string; children: JSX.Element }): JSX.Element {
  const [shown, setShown] = createSignal(0);
  const lift = createSpring(() => shown(), 'panel', { precision: 100 });
  const fade = createSpring(() => shown(), 'panel', { fadeOnly: true });
  onMount(() => setShown(1));
  return (
    <div class={props.class} style={{ opacity: Math.min(1, fade()), translate: `0 ${(1 - lift()) * 6}px` }}>
      {props.children}
    </div>
  );
}
