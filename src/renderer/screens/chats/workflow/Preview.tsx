/**
 * Preview: one image, video or audio file (the kind comes from src.mimeType).
 *   image   a 240 px well, contained; a live preview crossfades each new frame over the last (no flash) and
 *           shows the Live chip; click opens the full media viewer
 *   video, audio   the players from ../MediaPlayers
 */
import { createEffect, createSignal, For, Match, Show, Switch, type JSX } from 'solid-js';
import type { WorkflowElement } from '@engine/workflows/types';
import { isImage, mediaKey, openMediaViewer, type MediaItem } from '../../../components/media';
import { createSpring } from '../../../motion';
import { AudioPlayer, VideoPlayer } from '../MediaPlayers';
import { Spinner } from './shared';

type PreviewElement = Extract<WorkflowElement, { type: 'preview' }>;

/** Opens the full viewer on `items` at `index`, flying from the clicked element. */
export function openWorkflowMedia(items: MediaItem[], index: number, origin: (index: number) => HTMLElement | undefined): void {
  const images = items.filter(isImage);
  const target = images.indexOf(items[index]);
  if (target < 0) {
    return;
  }
  openMediaViewer({ items: images, index: target, origin: at => origin(items.indexOf(images[at])) });
}

/** One frame of the live stack: fades in over the previous frame once it has loaded. */
function Frame(props: { media: MediaItem; first: boolean; onShown: () => void }): JSX.Element {
  const [loaded, setLoaded] = createSignal(props.first);
  const opacity = createSpring(() => (loaded() ? 1 : 0), 'panel', { fadeOnly: true, precision: 0.01 });
  createEffect(() => {
    if (opacity() > 0.99) props.onShown();
  });
  return (
    <img
      class="wf-preview-image"
      src={props.media.file}
      alt={props.media.name}
      draggable={false}
      style={{ opacity: opacity() }}
      onLoad={() => setLoaded(true)}
    />
  );
}

function ImagePreview(props: { element: PreviewElement }): JSX.Element {
  let well: HTMLButtonElement | undefined;
  // The stack keeps the last frame shown under the newest one until the newest has faded in.
  // Plain copies: the store reconciles src in place, so the old frame must not change under the new one.
  const [frames, setFrames] = createSignal<MediaItem[]>([{ ...props.element.src }]);
  createEffect(() => {
    const next = { ...props.element.src };
    setFrames(current => (mediaKey(current[current.length - 1]) === mediaKey(next) ? current : [...current.slice(-1), next]));
  });
  const shown = (media: MediaItem) => {
    setFrames(current => {
      const index = current.findIndex(item => mediaKey(item) === mediaKey(media));
      return index > 0 ? current.slice(index) : current;
    });
  };
  return (
    <button
      type="button"
      class="wf-well wf-preview-well"
      ref={well}
      onClick={() => openWorkflowMedia([props.element.src], 0, () => well)}
    >
      <For each={frames()}>{(media, index) => <Frame media={media} first={index() === 0} onShown={() => shown(media)} />}</For>
      <Show when={props.element.live}>
        <span class="wf-chip wf-live-chip">
          <Spinner />
          <span class="wf-live-word">Live</span>
          <Show when={props.element.liveLabel}>
            <span class="wf-live-label">{props.element.liveLabel}</span>
          </Show>
        </span>
      </Show>
    </button>
  );
}

export function WorkflowPreview(props: { element: PreviewElement }): JSX.Element {
  const kind = () => {
    const mime = props.element.src?.mimeType ?? '';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    return 'image';
  };
  return (
    <div class="wf-preview">
      <Switch>
        <Match when={kind() === 'video'}>
          <VideoPlayer media={props.element.src} />
        </Match>
        <Match when={kind() === 'audio'}>
          <AudioPlayer media={props.element.src} />
        </Match>
        <Match when={kind() === 'image'}>
          <ImagePreview element={props.element} />
        </Match>
      </Switch>
      <Show when={props.element.caption || props.element.meta}>
        <div class="wf-caption-row">
          <span class="wf-caption-name" title={props.element.caption}>{props.element.caption}</span>
          <Show when={props.element.meta}>
            <span class="wf-caption-meta">{props.element.meta}</span>
          </Show>
        </div>
      </Show>
    </div>
  );
}

