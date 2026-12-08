/**
 * Preview: one image, video or audio file (the kind comes from src.mimeType).
 *   image   a 240 px well, contained; a live preview crossfades each new frame over the last (no flash) and
 *           shows the Live chip; click opens the full media viewer
 *   video   the well with a <video> and an inset controls bar (play, scrub track with knob, time)
 *   audio   a 56 px strip: round play button, a pseudo-waveform seeded by the file hash, time
 */
import { createEffect, createMemo, createSignal, For, Match, onCleanup, Show, Switch, type JSX } from 'solid-js';
import type { WorkflowElement } from '@engine/workflows/types';
import { isImage, mediaKey, openMediaViewer, type MediaItem } from '../../../components/media';
import { createSpring } from '../../../motion';
import { formatDuration, seededValues, Spinner } from './shared';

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

/** Seeks a media element from a pointer position on a track (click or drag). */
function scrubber(media: () => HTMLMediaElement | undefined) {
  return (event: PointerEvent) => {
    const track = event.currentTarget as HTMLElement;
    const seek = (clientX: number) => {
      const element = media();
      if (!element || !Number.isFinite(element.duration)) return;
      const rect = track.getBoundingClientRect();
      element.currentTime = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * element.duration;
    };
    track.setPointerCapture(event.pointerId);
    seek(event.clientX);
    const move = (moveEvent: PointerEvent) => seek(moveEvent.clientX);
    const up = () => {
      track.removeEventListener('pointermove', move);
      track.removeEventListener('pointerup', up);
      track.removeEventListener('pointercancel', up);
    };
    track.addEventListener('pointermove', move);
    track.addEventListener('pointerup', up);
    track.addEventListener('pointercancel', up);
  };
}

/** Play state, time and duration of a media element. */
function mediaClock() {
  const [element, setElement] = createSignal<HTMLMediaElement>();
  const [playing, setPlaying] = createSignal(false);
  const [time, setTime] = createSignal(0);
  const [duration, setDuration] = createSignal(0);
  let frame = 0;
  const tick = () => {
    const current = element();
    if (current) setTime(current.currentTime);
    frame = playing() ? requestAnimationFrame(tick) : 0;
  };
  onCleanup(() => cancelAnimationFrame(frame));
  const bind = (media: HTMLMediaElement) => {
    setElement(media);
    media.addEventListener('loadedmetadata', () => setDuration(Number.isFinite(media.duration) ? media.duration : 0));
    media.addEventListener('durationchange', () => setDuration(Number.isFinite(media.duration) ? media.duration : 0));
    media.addEventListener('timeupdate', () => setTime(media.currentTime));
    media.addEventListener('play', () => {
      setPlaying(true);
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(tick);
    });
    media.addEventListener('pause', () => setPlaying(false));
    media.addEventListener('ended', () => setPlaying(false));
  };
  const toggle = () => {
    const media = element();
    if (!media) return;
    if (media.paused) void media.play().catch(() => undefined);
    else media.pause();
  };
  const fraction = () => (duration() > 0 ? time() / duration() : 0);
  const label = () => `${formatDuration(time() * 1000)} / ${formatDuration(duration() * 1000)}`;
  return { element, bind, playing, toggle, fraction, label };
}

const playIcon = '<path d="M3.5 2.2L9.5 6L3.5 9.8V2.2Z" fill="currentColor"/>';
const pauseIcon = '<rect x="3" y="2.5" width="2" height="7" rx="0.5" fill="currentColor"/><rect x="7" y="2.5" width="2" height="7" rx="0.5" fill="currentColor"/>';

function PlayGlyph(props: { playing: boolean }): JSX.Element {
  return <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" innerHTML={props.playing ? pauseIcon : playIcon} />;
}

function VideoPreview(props: { element: PreviewElement }): JSX.Element {
  const clock = mediaClock();
  return (
    <div class="wf-well wf-preview-well">
      <video
        class="wf-preview-image"
        ref={clock.bind}
        src={props.element.src.file}
        preload="metadata"
        playsinline
        onClick={() => clock.toggle()}
      />
      <div class="wf-video-bar">
        <button type="button" class="wf-play" aria-label={clock.playing() ? 'Pause' : 'Play'} onClick={() => clock.toggle()}>
          <PlayGlyph playing={clock.playing()} />
        </button>
        <div class="wf-scrub" onPointerDown={scrubber(clock.element)}>
          <div class="wf-scrub-track">
            <div class="wf-scrub-fill" style={{ width: `${clock.fraction() * 100}%` }} />
          </div>
          <div class="wf-scrub-knob" style={{ left: `${clock.fraction() * 100}%` }} />
        </div>
        <span class="wf-media-time">{clock.label()}</span>
      </div>
    </div>
  );
}

const waveformBars = 96;

function AudioPreview(props: { element: PreviewElement }): JSX.Element {
  const clock = mediaClock();
  const bars = createMemo(() => seededValues(mediaKey(props.element.src), waveformBars));
  return (
    <div class="wf-audio">
      <audio ref={clock.bind} src={props.element.src.file} preload="metadata" />
      <button type="button" class="wf-audio-play" aria-label={clock.playing() ? 'Pause' : 'Play'} onClick={() => clock.toggle()}>
        <PlayGlyph playing={clock.playing()} />
      </button>
      <div class="wf-waveform" onPointerDown={scrubber(clock.element)}>
        <For each={bars()}>
          {(height, index) => (
            <span
              class="wf-wave-bar"
              classList={{ played: index() / waveformBars < clock.fraction() }}
              style={{ height: `${Math.round(4 + height * 28)}px` }}
            />
          )}
        </For>
      </div>
      <span class="wf-media-time">{clock.label()}</span>
    </div>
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
          <VideoPreview element={props.element} />
        </Match>
        <Match when={kind() === 'audio'}>
          <AudioPreview element={props.element} />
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

