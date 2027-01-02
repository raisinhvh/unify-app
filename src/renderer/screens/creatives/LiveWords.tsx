/**
 * What the agent does now, in one line that stays where it is: when the words change the old ones fade out and the new
 * ones fade in. Between two calls the agent is "Thinking" for a blink, so a change has to last a moment before it shows.
 */
import { createEffect, createMemo, createSignal, on, onCleanup, untrack, type JSX } from 'solid-js';
import { useSpring } from '../../motion';

/** How long after a change the words are looked at again. Back to the same by then: nothing moves. */
const settleDelay = 350;

export function LiveWords(props: { text: string; class?: string }): JSX.Element {
  // The chat behind the words changes all the time; the memo only passes on words that are really different.
  const wanted = createMemo(() => props.text);
  const [shown, setShown] = createSignal(untrack(wanted));
  const fade = useSpring(1, 'control');
  let element!: HTMLDivElement;
  let timer: number | undefined;

  fade.onChange(value => {
    element.style.opacity = value >= 1 ? '' : String(Math.max(0, value));
  });
  fade.onRest(value => {
    if (value !== 0) return;
    setShown(untrack(wanted));
    fade.set(1, 'control');
  });

  createEffect(on(wanted, next => {
    if (next === untrack(shown)) {
      // Changed back while fading out: the same words come back from where they are.
      fade.set(1, 'control');
      return;
    }
    // A running timer is kept, so words that keep changing still get their turn.
    timer ??= window.setTimeout(() => {
      timer = undefined;
      if (untrack(wanted) !== untrack(shown)) fade.set(0, 'exit');
    }, settleDelay);
  }, { defer: true }));
  onCleanup(() => window.clearTimeout(timer));

  return <div ref={element} class={props.class}>{shown()}</div>;
}
