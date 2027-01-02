/** The stages under the picture: what was finished, the live one, and the final picture. Each one can be looked at. */
import { createEffect, For, on, onCleanup, onMount, Show, type JSX } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { Arrive } from '../../motion';
import { createGlide } from './glide';
import { createImage, finalSource, liveSource, type ImageSource } from './images';
import { Picture } from './Picture';
import { isRunning } from './state';
import { currentView, showView } from './view';

/** Picture height of a tile; the width follows the format within these limits. */
const tileHeight = 56;
const tileWidths = { least: 64, most: 104 };

interface Stage {
  view: string;
  name: string;
  source: ImageSource | undefined;
}

export function Strip(props: { creative: Creative }): JSX.Element {
  let scroller!: HTMLDivElement;
  const tiles = new Map<string, HTMLElement>();

  const finished = () => props.creative.status === 'done' && !!props.creative.final;
  const stageKeys = (): string[] => [
    ...props.creative.milestones.map(milestone => milestone.id),
    ...(finished() ? [] : ['live']),
    ...(props.creative.final ? ['final'] : []),
  ];

  const stage = (view: string): Stage => {
    if (view === 'live') {
      return {
        view,
        name: isRunning(props.creative) ? 'Live' : 'Latest',
        source: liveSource(props.creative),
      };
    }
    if (view === 'final') {
      return {
        view,
        name: 'Final',
        source: finalSource(props.creative),
      };
    }
    const milestone = props.creative.milestones.find(item => item.id === view);
    return {
      view,
      name: milestone?.name ?? '',
      source: milestone && { id: props.creative.id, file: milestone.frame },
    };
  };

  const tileWidth = () => {
    const { width, height } = props.creative.format;
    return Math.round(Math.max(tileWidths.least, Math.min(tileWidths.most, tileHeight * width / height)));
  };

  const selected = () => currentView(props.creative);
  const glide = createGlide(() => {
    stageKeys();
    return tiles.get(selected());
  });

  // Keep the stage being looked at in view, also when a new one pushes it to the right.
  const keepInView = () => {
    const tile = tiles.get(selected());
    if (!tile) return;
    const left = tile.offsetLeft - 12;
    const right = tile.offsetLeft + tile.offsetWidth + 12;
    if (left < scroller.scrollLeft) scroller.scrollTo({ left, behavior: 'smooth' });
    else if (right > scroller.scrollLeft + scroller.clientWidth) {
      scroller.scrollTo({ left: right - scroller.clientWidth, behavior: 'smooth' });
    }
  };
  createEffect(on(() => [selected(), stageKeys().length] as const, () => queueMicrotask(keepInView)));
  onMount(() => {
    const observer = new ResizeObserver(keepInView);
    observer.observe(scroller);
    onCleanup(() => observer.disconnect());
  });

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const keys = stageKeys();
    const next = keys[Math.max(0, Math.min(keys.length - 1, keys.indexOf(selected()) + step))];
    showView(props.creative, next);
    tiles.get(next)?.querySelector('button')?.focus({ preventScroll: true });
  };

  return (
    <div
      ref={scroller}
      class="creative-strip"
      role="group"
      aria-label="Stages"
      style={{
        '--tile-width': `${tileWidth()}px`,
        '--tile-width-units': tileWidth(),
        '--tile-height-units': tileHeight,
      }}
      onKeyDown={onKeyDown}
    >
      <For each={stageKeys()}>
        {view => {
          const url = createImage(() => stage(view).source);
          return (
            <Arrive
              ref={element => tiles.set(view, element)}
              class="creative-tile"
              fromX={8}
              fromY={0}
            >
              <button
                type="button"
                class="creative-tile-button"
                classList={{ selected: selected() === view }}
                aria-pressed={selected() === view}
                title={stage(view).name}
                onClick={() => showView(props.creative, view)}
              >
                <Picture url={url()} alt="" class="creative-tile-picture" />
                <span class="creative-tile-name type-label">{stage(view).name}</span>
              </button>
            </Arrive>
          );
        }}
      </For>
      <Show when={!props.creative.final}>
        <div class="creative-tile pending">
          <div class="creative-tile-picture empty" />
          <span class="creative-tile-name type-label">Final</span>
        </div>
      </Show>
      <div ref={glide.ref} class="creative-tile-ring" aria-hidden="true" />
    </div>
  );
}
