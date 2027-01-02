/**
 * A picture that dissolves into the next one. The new image is decoded first and then fades in over the old one, which
 * stays fully visible underneath, so the picture never flashes, blinks or shows the surface behind it.
 */
import { createEffect, createSignal, For, on, onCleanup, type JSX } from 'solid-js';
import { Spring } from '../../motion';
import type { SpringToken } from '../../motion';

/** Slower than the chrome around it: frames should melt into each other. */
const dissolve: SpringToken = { period: 0.5, damping: 1 };
/** How long a picture may stay after its source went away, so a quick switch does not show an empty box. */
const emptyDelay = 160;

interface Layer {
  url: string;
  opacity: Spring;
}

export function Picture(props: {
  url: string | undefined;
  alt: string;
  class?: string;
}): JSX.Element {
  const [layers, setLayers] = createSignal<Layer[]>([]);
  let turn = 0;
  let emptyTimer: number | undefined;

  const clear = () => {
    for (const layer of layers()) layer.opacity.stop();
    setLayers([]);
  };

  const show = (url: string) => {
    const opacity = new Spring(0, dissolve);
    opacity.onRest(() => {
      // Fully covered now: everything below the new picture can go.
      setLayers(current => {
        const index = current.findIndex(layer => layer.opacity === opacity);
        for (const covered of current.slice(0, index)) covered.opacity.stop();
        return current.slice(index);
      });
    });
    setLayers(current => [...current, { url, opacity }]);
    opacity.set(1);
  };

  createEffect(on(() => props.url, url => {
    turn += 1;
    const current = turn;
    window.clearTimeout(emptyTimer);
    if (!url) {
      emptyTimer = window.setTimeout(clear, emptyDelay);
      return;
    }
    const image = new Image();
    image.src = url;
    const ready = () => {
      if (current === turn) show(url);
    };
    image.decode().then(ready, ready);
  }));

  onCleanup(() => {
    turn += 1;
    window.clearTimeout(emptyTimer);
    for (const layer of layers()) layer.opacity.stop();
  });

  return (
    <div class={`creative-image${props.class ? ` ${props.class}` : ''}`}>
      <For each={layers()}>
        {layer => (
          <img
            ref={element => {
              element.style.opacity = String(layer.opacity.value);
              layer.opacity.onChange(value => {
                element.style.opacity = String(Math.max(0, Math.min(1, value)));
              });
            }}
            src={layer.url}
            alt={props.alt}
            draggable={false}
          />
        )}
      </For>
    </div>
  );
}
