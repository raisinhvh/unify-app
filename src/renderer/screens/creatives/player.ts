/**
 * Where the video is: the frame that shows, and whether it runs. The timeline, the live view and the keys all use this one
 * playhead. Everything is counted in whole frames. Pictures have no frames; then `moment()` is undefined.
 *
 *   frame()          the frame on screen
 *   play() pause()   `playing()` tells which
 *   seek(frame)      goes there at once and stops playing; for a drag call it on every move, between setScrubbing(true/false)
 *   glideTo(frame)   travels there, for the agent's work
 *   moment()         the clips as they look at that frame: still layers with the ids of their clips
 *
 * The recordings (playerMedia.ts) are only held while a screen is attached with `attachPlayer`.
 */
import { createEffect, createMemo, createRoot, createSignal, on, untrack } from 'solid-js';
import { clipsOf, frameAt, hasSound, loudnessAt, videoFrames, type Clip, type Moment } from '@engine/creatives/timeline';
import { picture } from './display';
import { fileUrl } from './making';
import { allReady, mediaDrift, releaseMedia, restSound, setWanted, soundTime, wakeSound, type Wanted } from './playerMedia';
import { selectedCreative } from './state';

const defaultRate = 30;
const glideTime = 300;
/** Clips starting this soon are loaded and stand ready. */
const ahead = 1;
/** Playing starts after this even when a recording is not ready. */
const longestStart = 400;

const [frame, setFrame] = createSignal(0);
const [playing, setPlaying] = createSignal(false);
/** The playhead or a clip is being dragged: pictures may be coarser. */
const [scrubbing, setScrubbing] = createSignal(false);
/** The playhead is travelling for the agent's work. */
const [gliding, setGliding] = createSignal(false);
export { frame, gliding, playing, scrubbing, setScrubbing };

export const isVideo = (): boolean => selectedCreative()?.kind === 'video';
export const fps = (): number => selectedCreative()?.format.fps ?? defaultRate;

/** How many frames the video has. The playhead may stand one past the last, where nothing shows. */
export const length = createRoot(() => createMemo(() => {
  const current = picture();
  return current && isVideo() ? videoFrames(current, fps()) : 0;
}));

export const moment = createRoot(() => createMemo<Moment | undefined>(() => {
  const creative = selectedCreative();
  const current = picture();
  return creative && current && isVideo() ? frameAt(current, frame(), fps(), creative.format) : undefined;
}));

/* The recordings --------------------------------------------------------------------------------------------- */

const [screens, setScreens] = createSignal(0);

/** What the recordings have to do at `seconds` into the video. */
function wantedAt(seconds: number, running: boolean): Wanted[] {
  const creative = selectedCreative();
  const current = picture();
  const now = moment();
  if (!creative || !current || !now) return [];
  const clips = new Map(clipsOf(current).map(clip => [clip.id, clip]));
  const list: Wanted[] = [];
  const listed = new Set<string>();
  const add = (clip: Clip, at: number, run: boolean) => {
    const { content, time } = clip;
    if ((content.type !== 'video' && content.type !== 'audio') || listed.has(clip.id)) return;
    listed.add(clip.id);
    const inside = at >= time.start && at < time.start + time.length;
    const into = time.from + Math.max(0, at - time.start) * time.speed;
    list.push({
      clip: clip.id,
      url: fileUrl(creative.id, content.file),
      kind: content.type,
      time: Math.max(0, Math.min(into, content.duration - 1 / fps())),
      speed: time.speed,
      gain: inside && hasSound(clip) ? loudnessAt(time, at - time.start) : 0,
      run,
    });
  };
  for (const source of now.sources) {
    const clip = clips.get(source.layer);
    if (!clip) continue;
    add(clip, seconds, running);
    // At rest the picture is the frame's own, not one between.
    if (!running) list[list.length - 1].time = source.time;
  }
  for (const clip of clips.values()) {
    const { start, length: long } = clip.time;
    if (!clip.hidden && clip.content.type === 'audio' && seconds >= start && seconds < start + long) add(clip, seconds, running);
  }
  for (const clip of clips.values()) {
    const { start } = clip.time;
    if (!clip.hidden && start > seconds && start <= seconds + ahead) add(clip, start, false);
  }
  return list;
}

/* Running ---------------------------------------------------------------------------------------------------- */

let animation = 0;
let timer = 0;

function stop(): void {
  cancelAnimationFrame(animation);
  window.clearTimeout(timer);
  animation = 0;
  setGliding(false);
}

export function pause(): void {
  stop();
  if (!playing()) return;
  restSound();
  setPlaying(false);
}

export function seek(to: number): void {
  pause();
  setFrame(Math.max(0, Math.round(to)));
}

export function glideTo(to: number): void {
  pause();
  const from = frame();
  const target = Math.max(0, Math.round(to));
  if (target === from) return;
  const started = performance.now();
  setGliding(true);
  const step = () => {
    const part = Math.min(1, (performance.now() - started) / glideTime);
    setFrame(Math.round(from + (target - from) * part * part * (3 - 2 * part)));
    if (part < 1) animation = requestAnimationFrame(step);
    else setGliding(false);
  };
  animation = requestAnimationFrame(step);
}

/** Runs `tick` on the next animation frame, or soon after for a covered window, which gets none. */
function next(tick: () => void): void {
  const once = () => {
    cancelAnimationFrame(animation);
    window.clearTimeout(timer);
    tick();
  };
  animation = requestAnimationFrame(once);
  timer = window.setTimeout(once, 100);
}

/** Seconds into the video, by the sound clock whenever it runs. */
let position = 0;

/** From the start again when it is at the end. */
export function play(): void {
  if (!length() || playing()) return;
  stop();
  const first = frame() >= length() - 1 ? 0 : frame();
  setFrame(first);
  setPlaying(true);
  wakeSound();
  position = first / fps();
  const asked = performance.now();
  let clock: { wall: number; sound: number | undefined; moved: number } | undefined;
  const tick = () => {
    const now = performance.now();
    const sound = soundTime();
    if (!clock) {
      const starting = untrack(() => wantedAt(position, true));
      setWanted(starting, false);
      if (!allReady(starting) && now - asked < longestStart) {
        next(tick);
        return;
      }
      clock = { wall: now, sound, moved: now };
    } else {
      let passed = (now - clock.wall) / 1000;
      if (sound !== undefined && clock.sound !== undefined) {
        if (sound > clock.sound) {
          passed = sound - clock.sound;
          clock.moved = now;
        } else if (now - clock.moved < 200) {
          passed = 0;
        }
      }
      position += Math.max(0, passed);
      clock.wall = now;
      clock.sound = sound;
    }
    const reached = Math.floor(position * fps() + 0.001);
    if (reached >= length()) {
      setFrame(Math.max(0, length() - 1));
      pause();
      return;
    }
    setFrame(reached);
    setWanted(untrack(() => wantedAt(position, true)), true);
    next(tick);
  };
  next(tick);
}

export const toggle = (): void => (playing() ? pause() : play());

/** A screen that shows the video is there. The returned function lets the recordings go again. */
export function attachPlayer(): () => void {
  setScreens(count => count + 1);
  return () => {
    setScreens(count => count - 1);
    if (untrack(screens) > 0) return;
    pause();
    releaseMedia();
  };
}

createRoot(() => {
  createEffect(on(() => selectedCreative()?.id, () => seek(0)));
  // At rest the recordings follow the playhead and the record.
  createEffect(() => {
    if (!screens() || playing()) return;
    if (!isVideo()) {
      untrack(releaseMedia);
      return;
    }
    const at = frame() / fps();
    const wanted = wantedAt(at, false);
    untrack(() => setWanted(wanted, false));
  });
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) pause();
});

if (import.meta.env.DEV) {
  Object.assign(window, { __player: { frame, playing, play, pause, seek, fps, length, position: () => position, drift: mediaDrift } });
}
