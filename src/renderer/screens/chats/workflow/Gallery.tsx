/** Gallery: up to four 120 px cover tiles in equal columns with captions; a click opens the full viewer. */
import { For, Show, type JSX } from 'solid-js';
import type { WorkflowElement } from '@engine/workflows/types';
import { Presence } from '../../../motion';
import { thumbSource } from '../../../components/media';
import { openWorkflowMedia } from './Preview';

type GalleryElement = Extract<WorkflowElement, { type: 'gallery' }>;

export function WorkflowGallery(props: { element: GalleryElement }): JSX.Element {
  const tiles: HTMLElement[] = [];
  const open = (index: number) =>
    openWorkflowMedia(
      props.element.items.map(item => item.src),
      index,
      at => tiles[at],
    );
  return (
    <div class="wf-tiles" style={{ 'grid-template-columns': `repeat(${Math.max(1, props.element.items.length)}, minmax(0, 1fr))` }}>
      <For each={props.element.items}>
        {(item, index) => (
          <Presence when from={0.98}>
            <div class="wf-tile">
              <button type="button" class="wf-tile-image" ref={element => (tiles[index()] = element)} onClick={() => open(index())}>
                <img src={thumbSource(item.src)} alt={item.caption ?? item.src.name} draggable={false} />
              </button>
              <Show when={item.caption}>
                <span class="wf-tile-caption" title={item.caption}>{item.caption}</span>
              </Show>
            </div>
          </Presence>
        )}
      </For>
    </div>
  );
}
