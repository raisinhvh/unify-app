/** Play, the place in the video and how long it is. The whole strip can be dragged, not only the thin line. */
import { onCleanup, type JSX } from 'solid-js';
import { Glyph } from '../../../../renderer/screens/creatives/glyphs';
import {
  fps,
  frame,
  length,
  pause,
  play,
  playing,
  seek,
  setScrubbing,
  toggle,
} from '../../../../renderer/screens/creatives/player';

function time(seconds: number): string {
  const whole = Math.floor(seconds + 0.001);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function VideoControls(props: { disabled: boolean }): JSX.Element {
  let track!: HTMLDivElement;
  let dragging = false;
  let resume = false;
  const last = () => Math.max(1, length() - 1);
  const done = () => Math.min(1, frame() / last());

  const seekTo = (event: PointerEvent) => {
    const box = track.getBoundingClientRect();
    const part = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
    seek(Math.round(part * last()));
  };
  const onPointerDown = (event: PointerEvent) => {
    if (props.disabled) return;
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    dragging = true;
    resume = playing();
    pause();
    setScrubbing(true);
    seekTo(event);
  };
  const onPointerMove = (event: PointerEvent) => {
    if (dragging) seekTo(event);
  };
  const onPointerUp = () => {
    if (!dragging) return;
    dragging = false;
    setScrubbing(false);
    if (resume) play();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = event.key === 'ArrowRight' ? fps() : -fps();
    seek(Math.max(0, Math.min(last(), frame() + step)));
  };
  onCleanup(() => {
    if (dragging) setScrubbing(false);
  });

  return (
    <div class="phone-creative-controls" classList={{ disabled: props.disabled }}>
      <button
        type="button"
        class="icon-button phone-creative-tap"
        aria-label={playing() ? 'Pause the video' : 'Play the video'}
        disabled={props.disabled}
        onClick={toggle}
      >
        <Glyph name={playing() ? 'pause' : 'play'} size={18} />
      </button>
      <div
        class="phone-creative-scrubber"
        role="slider"
        tabIndex={0}
        aria-label="Place in the video"
        aria-valuemin={0}
        aria-valuemax={Math.round(length() / fps())}
        aria-valuenow={Math.round(frame() / fps())}
        aria-valuetext={`${time(frame() / fps())} of ${time(length() / fps())}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
      >
        <div ref={track} class="phone-creative-track">
          <div class="phone-creative-track-done" style={{ width: `${done() * 100}%` }} />
          <div class="phone-creative-track-thumb" style={{ left: `${done() * 100}%` }} />
        </div>
      </div>
      <span class="phone-creative-time">
        {time(frame() / fps())}
        <span>{time(length() / fps())}</span>
      </span>
    </div>
  );
}
