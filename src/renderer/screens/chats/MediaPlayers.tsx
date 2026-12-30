/**
 * Players for one media file, used by workflow cards and the chat timeline (styles: workflow/workflow.css, which
 * reads --wf-meta from the parent).
 *   VideoPlayer   the 240 px well with a <video> and an inset controls bar (play, scrub track with knob, time)
 *   AudioPlayer   a 56 px strip: round play button, a pseudo-waveform seeded by the file hash, time
 */
import { createMemo, createSignal, For, onCleanup, onMount, type JSX } from 'solid-js';
import { mediaKey, type MediaItem } from '../../components/media';
import { formatDuration, seededValues } from './workflow/shared';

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

export function VideoPlayer(props: { media: MediaItem }): JSX.Element {
  const clock = mediaClock();
  return (
    <div class="wf-well wf-preview-well">
      <video
        class="wf-preview-image"
        ref={clock.bind}
        src={props.media.file}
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

/** Width (px) of one waveform bar with the gap after it, and that gap. */
const barStep = 4;
const barGap = 2;

export function AudioPlayer(props: { media: MediaItem }): JSX.Element {
  const clock = mediaClock();
  let waveform: HTMLDivElement | undefined;
  // As many bars as fit, so the played part always ends where the pointer seeks to.
  const [count, setCount] = createSignal(0);
  onMount(() => {
    const observer = new ResizeObserver(() => setCount(Math.floor((waveform!.clientWidth + barGap) / barStep)));
    observer.observe(waveform!);
    onCleanup(() => observer.disconnect());
  });
  const bars = createMemo(() => seededValues(mediaKey(props.media), count()));
  return (
    <div class="wf-audio">
      <audio ref={clock.bind} src={props.media.file} preload="metadata" />
      <button type="button" class="wf-audio-play" aria-label={clock.playing() ? 'Pause' : 'Play'} onClick={() => clock.toggle()}>
        <PlayGlyph playing={clock.playing()} />
      </button>
      <div class="wf-waveform" ref={waveform} onPointerDown={scrubber(clock.element)}>
        <For each={bars()}>
          {(height, index) => (
            <span
              class="wf-wave-bar"
              classList={{ played: index() / count() < clock.fraction() }}
              style={{ height: `${Math.round(4 + height * 28)}px` }}
            />
          )}
        </For>
      </div>
      <span class="wf-media-time">{clock.label()}</span>
    </div>
  );
}
