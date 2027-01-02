/**
 * Everything that is dragged on the timeline: clips, their ends, their fades and the playhead. The first part works out
 * where something lands and is pure; the second listens to the pointer. A drag shows its result in the live view through
 * the editor's begin, preview and commit, so it is one step to undo, and Escape gives it up.
 */
import { createSignal } from 'solid-js';
import { MAX_TRACK, type Picture } from '@engine/creatives/picture';
import {
  clipsOf,
  endFrame,
  firstFrame,
  isFree,
  isSound,
  trimmed,
  type Clip,
} from '@engine/creatives/timeline';
import { picture } from './display';
import { begin, cancel, commit, isHeld, preview, select, setValues } from './editor';
import { fps, frame, seek, setScrubbing } from './player';
import { clipById, secondsText } from './timelineActions';
import { rowOf, snapping, trackAt, type Rows } from './timelineView';

/* Places ----------------------------------------------------------------------------------------------------- */

const snapReach = 8;
/** Below this many px per second, whole seconds would catch everything. */
const secondsNeed = 40;

/** Frames that attract: the start, the playhead, and where other clips begin and end. */
function snapPoints(current: Picture, except: string | undefined, playhead: number | undefined): number[] {
  const points = [0];
  if (playhead !== undefined) points.push(playhead);
  for (const clip of clipsOf(current)) {
    if (clip.id !== except) points.push(firstFrame(clip.time, fps()), endFrame(clip.time, fps()));
  }
  return points;
}

/** The nearest attracting frame within reach. Clips win over whole seconds. */
function snapTo(at: number, points: readonly number[], zoom: number): number | undefined {
  const reach = snapReach / zoom * fps();
  let found: number | undefined;
  for (const point of points) {
    const distance = Math.abs(point - at);
    if (distance <= reach && (found === undefined || distance < Math.abs(found - at))) found = point;
  }
  if (found !== undefined || zoom < secondsNeed) return found;
  const second = Math.round(at / fps()) * fps();
  return Math.abs(second - at) <= reach ? second : undefined;
}

interface Landing {
  track: number;
  /** Frames. */
  start: number;
}

/** The free place nearest to the wanted one: a little to the side on the same track, or else the next free track. */
function land(others: Picture, clip: Clip, wanted: Landing, zoom: number): Landing | undefined {
  const rate = fps();
  const sound = isSound(clip.content);
  const size = endFrame(clip.time, rate) - firstFrame(clip.time, rate);
  const free = (track: number, start: number) => isFree(others, sound, track, start / rate, size / rate, rate);
  if (free(wanted.track, wanted.start)) return wanted;
  const row = clipsOf(others).filter(other => other.time.track === wanted.track && isSound(other.content) === sound);
  const beside = row
    .flatMap(other => [endFrame(other.time, rate), firstFrame(other.time, rate) - size])
    .filter(start => start >= 0 && free(wanted.track, start))
    .sort((first, second) => Math.abs(first - wanted.start) - Math.abs(second - wanted.start))[0];
  const sidestep = Math.max(size / 2, 60 / zoom * rate);
  if (beside !== undefined && Math.abs(beside - wanted.start) <= sidestep) return { track: wanted.track, start: beside };
  for (let track = wanted.track + 1; track <= MAX_TRACK; track++) {
    if (free(track, wanted.start)) return { track, start: wanted.start };
  }
  return beside === undefined ? undefined : { track: wanted.track, start: beside };
}

/** How far an end can go before it touches the next clip on its track. */
function roomFor(current: Picture, clip: Clip, edge: 'start' | 'end'): number {
  const rate = fps();
  const first = firstFrame(clip.time, rate);
  const end = endFrame(clip.time, rate);
  const row = clipsOf(current).filter(other => other.id !== clip.id && other.time.track === clip.time.track
    && isSound(other.content) === isSound(clip.content));
  return edge === 'start'
    ? row.reduce((least, other) => endFrame(other.time, rate) <= first ? Math.max(least, endFrame(other.time, rate)) : least, 0)
    : row.reduce((most, other) => firstFrame(other.time, rate) >= end ? Math.min(most, firstFrame(other.time, rate)) : most, Infinity);
}

/* What is being dragged -------------------------------------------------------------------------------------- */

export type Grip = 'move' | 'start' | 'end' | 'fadeIn' | 'fadeOut';

export interface Drag {
  clip: string;
  grip: Grip;
  sound: boolean;
  /** Where the clip hangs on the pointer, px in the tracks. Only for 'move'. */
  held?: { left: number; top: number };
  /** Where it will lie. Only for 'move'. */
  landing?: { track: number; start: number; length: number };
  /** Seconds of the thin line. */
  guide?: number;
  /** What the drag makes of it, in a few letters. */
  note?: string;
}

const [drag, setDrag] = createSignal<Drag>();
/** The clip that was just let go and slides the last bit to its place. */
const [settling, setSettling] = createSignal<string>();
const [scrubGuide, setScrubGuide] = createSignal<number>();
/** The user has the timeline in hand, so it must not move by itself. */
const [touched, setTouched] = createSignal(false);
export { drag, scrubGuide, settling, touched };

const settleTime = 260;
const touchTime = 2_500;
let touchEnds = 0;
let settleEnds = 0;

/** Any wheel, press or key on the timeline. */
export function touch(): void {
  setTouched(true);
  window.clearTimeout(touchEnds);
  touchEnds = window.setTimeout(() => {
    if (drag()) touch();
    else setTouched(false);
  }, touchTime);
}

/** The timeline as the gestures need it. */
export interface Board {
  /** The element that scrolls. */
  scroller: () => HTMLElement;
  /** The element whose left edge is the video's first frame and whose top is the first track. */
  tracks: () => HTMLElement;
  zoom: () => number;
  rows: () => Rows;
}

/* Pointer ---------------------------------------------------------------------------------------------------- */

const threshold = 4;
const edgeReach = 44;
const fastest = 14;

interface Move {
  event: PointerEvent;
  /** Px in the tracks. */
  x: number;
  y: number;
}

/** Follows one press until it ends. `onMove` also runs while the view scrolls by itself at an edge. */
function follow(board: Board, down: PointerEvent, handlers: {
  threshold: number;
  onStart?: () => void;
  onMove: (move: Move) => void;
  /** `given up` after Escape or when the press was lost. */
  onEnd: (moved: boolean, givenUp: boolean) => void;
}): void {
  let last = down;
  let moved = handlers.threshold === 0;
  let scrolling = 0;
  const place = (event: PointerEvent): Move => {
    const box = board.tracks().getBoundingClientRect();
    return { event, x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const edgeSpeed = (at: number, low: number, high: number) => {
    const into = at < low + edgeReach ? at - low - edgeReach : at > high - edgeReach ? at - high + edgeReach : 0;
    return Math.max(-1, Math.min(1, into / edgeReach)) * fastest;
  };
  const scroll = () => {
    scrolling = requestAnimationFrame(scroll);
    const scroller = board.scroller();
    const box = scroller.getBoundingClientRect();
    const before = [scroller.scrollLeft, scroller.scrollTop];
    scroller.scrollLeft += edgeSpeed(last.clientX, box.left, box.right);
    if (scroller.scrollHeight > scroller.clientHeight) {
      const speed = edgeSpeed(last.clientY, box.top, box.bottom);
      scroller.scrollTop += Math.abs(speed) < 2 ? 0 : speed / 2;
    }
    if (before[0] !== scroller.scrollLeft || before[1] !== scroller.scrollTop) handlers.onMove(place(last));
  };
  const onMove = (event: PointerEvent) => {
    if (event.pointerId !== down.pointerId) return;
    last = event;
    if (!moved) {
      if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < handlers.threshold) return;
      moved = true;
      handlers.onStart?.();
      scrolling = requestAnimationFrame(scroll);
    }
    touch();
    handlers.onMove(place(event));
  };
  const finish = (givenUp: boolean) => {
    cancelAnimationFrame(scrolling);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onLost);
    window.removeEventListener('blur', onLost);
    window.removeEventListener('keydown', onKey, true);
    document.documentElement.classList.remove('timeline-dragging');
    handlers.onEnd(moved, givenUp);
  };
  const onUp = (event: PointerEvent) => {
    if (event.pointerId === down.pointerId) finish(false);
  };
  const onLost = () => finish(true);
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Alt') {
      // Windows would give the keyboard to the window's menu.
      event.preventDefault();
      return;
    }
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    finish(true);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onLost);
  window.addEventListener('blur', onLost);
  window.addEventListener('keydown', onKey, true);
  document.documentElement.classList.add('timeline-dragging');
  touch();
  if (moved) {
    handlers.onStart?.();
    handlers.onMove(place(down));
    scrolling = requestAnimationFrame(scroll);
  }
}

const snapsNow = (event: PointerEvent): boolean => snapping() && !event.altKey;

/** The playhead follows the pointer. */
export function dragPlayhead(board: Board, down: PointerEvent): void {
  if (down.button !== 0) return;
  down.preventDefault();
  const before = frame();
  follow(board, down, {
    threshold: 0,
    onStart: () => setScrubbing(true),
    onMove: ({ event, x }) => {
      const at = Math.max(0, x / board.zoom() * fps());
      const current = picture();
      const caught = current && snapsNow(event) ? snapTo(at, snapPoints(current, undefined, undefined), board.zoom()) : undefined;
      setScrubGuide(caught === undefined ? undefined : caught / fps());
      seek(caught ?? at);
    },
    onEnd: (_moved, givenUp) => {
      setScrubGuide(undefined);
      setScrubbing(false);
      if (givenUp) seek(before);
    },
  });
}

/** A press on a clip, on one of its ends or on a fade. Without a move it only selects. */
export function dragClip(board: Board, down: PointerEvent, id: string, grip: Grip): void {
  if (down.button !== 0) return;
  down.stopPropagation();
  down.preventDefault();
  select(id);
  const clip = clipById(id);
  const whole = picture();
  if (!clip || !whole) return;
  const others = { ...whole, layers: whole.layers.filter(layer => layer.id !== id) };
  const playhead = frame();
  const sound = isSound(clip.content);
  const box = board.tracks().getBoundingClientRect();
  const row = rowOf(board.rows(), sound, clip.time.track);
  const grab = {
    x: down.clientX - box.left - clip.time.start * board.zoom(),
    y: down.clientY - box.top - (row?.top ?? 0),
  };
  const gesture = gestures[grip]({ board, clip, others, playhead, sound, grab, whole });
  let started = false;
  follow(board, down, {
    threshold: grip === 'move' ? threshold : 2,
    onStart: () => {
      started = true;
      begin(id);
      if (grip === 'start' || grip === 'end') setScrubbing(true);
    },
    onMove: move => {
      // Given up elsewhere, or the clip is gone.
      if (!isHeld() || !clipById(id)) return;
      setDrag({ clip: id, grip, sound, ...gesture.move(move) });
    },
    onEnd: (_moved, givenUp) => {
      const last = drag();
      setDrag(undefined);
      if (!started) return;
      if (grip === 'move') settle(id);
      if (givenUp || !last) cancel();
      else commit(gesture.label());
      if (grip === 'start' || grip === 'end') {
        setScrubbing(false);
        seek(playhead);
      }
    },
  });
}

function settle(id: string): void {
  setSettling(id);
  window.clearTimeout(settleEnds);
  settleEnds = window.setTimeout(() => setSettling(undefined), settleTime);
}

interface Held {
  board: Board;
  clip: Clip;
  whole: Picture;
  /** The video without the clip. */
  others: Picture;
  playhead: number;
  sound: boolean;
  /** Where in the clip the pointer took it. */
  grab: { x: number; y: number };
}

interface Gesture {
  move: (move: Move) => Partial<Drag>;
  label: () => string;
}

const gestures: Record<Grip, (held: Held) => Gesture> = {
  move: moving,
  start: held => trimming(held, 'start'),
  end: held => trimming(held, 'end'),
  fadeIn: held => fading(held, 'fadeIn'),
  fadeOut: held => fading(held, 'fadeOut'),
};

function moving({ board, clip, others, playhead, sound, grab }: Held): Gesture {
  const rate = fps();
  const size = endFrame(clip.time, rate) - firstFrame(clip.time, rate);
  const points = snapPoints(others, clip.id, playhead);
  const home = { track: clip.time.track, start: firstFrame(clip.time, rate) };
  // The tracks keep their places while something is in the hand; a new one opens on letting go.
  const rows = board.rows();
  return {
    move: ({ event, x, y }) => {
      const zoom = board.zoom();
      const left = x - grab.x;
      const top = y - grab.y;
      const free = Math.max(0, left / zoom * rate);
      let start = Math.round(free);
      let guide: number | undefined;
      if (snapsNow(event)) {
        const byStart = snapTo(free, points, zoom);
        const byEnd = snapTo(free + size, points, zoom);
        const startIsNearer = byStart !== undefined
          && (byEnd === undefined || Math.abs(byStart - free) <= Math.abs(byEnd - free - size));
        if (startIsNearer) {
          start = byStart;
          guide = byStart;
        } else if (byEnd !== undefined && byEnd >= size) {
          start = byEnd - size;
          guide = byEnd;
        }
      }
      const track = Math.min(MAX_TRACK, trackAt(rows, sound, y));
      const landing = land(others, clip, { track, start }, zoom) ?? home;
      if (landing.start !== start) guide = undefined;
      preview(setValues(clip.id, { time: { start: landing.start / rate, track: landing.track } }));
      return {
        held: { left, top },
        landing: { track: landing.track, start: landing.start / rate, length: clip.time.length },
        ...(guide === undefined ? {} : { guide: guide / rate }),
      };
    },
    label: () => `Moved ${clip.name}`,
  };
}

function trimming({ board, clip, whole, playhead, grab }: Held, edge: 'start' | 'end'): Gesture {
  const rate = fps();
  const points = snapPoints(whole, clip.id, playhead);
  const limit = roomFor(whole, clip, edge);
  const from = edge === 'start' ? firstFrame(clip.time, rate) : endFrame(clip.time, rate);
  // The end keeps its distance to the pointer, so it does not jump when taken.
  const off = edge === 'start' ? grab.x : grab.x - (from - firstFrame(clip.time, rate)) / rate * board.zoom();
  let length = clip.time.length;
  return {
    move: ({ event, x }) => {
      const at = (x - off) / board.zoom() * rate;
      const caught = snapsNow(event) ? snapTo(at, points, board.zoom()) : undefined;
      const wanted = Math.round(caught ?? at);
      const inside = edge === 'start' ? Math.max(limit, wanted) : Math.min(limit, wanted);
      const time = trimmed(clip, edge, inside, rate);
      length = time.length ?? length;
      const start = time.start ?? clip.time.start;
      const reached = Math.round((edge === 'start' ? start : start + length) * rate);
      preview(setValues(clip.id, { time }));
      seek(edge === 'start' ? reached : reached - 1);
      return {
        note: secondsText(length),
        ...(caught === reached ? { guide: reached / rate } : {}),
      };
    },
    label: () => `${length < clip.time.length ? 'Shortened' : 'Lengthened'} ${clip.name}`,
  };
}

function fading({ board, clip }: Held, side: 'fadeIn' | 'fadeOut'): Gesture {
  const { start, length } = clip.time;
  const most = length - clip.time[side === 'fadeIn' ? 'fadeOut' : 'fadeIn'];
  return {
    move: ({ x }) => {
      const at = x / board.zoom() - start;
      const wanted = side === 'fadeIn' ? at : length - at;
      const fade = Math.round(Math.max(0, Math.min(most, wanted)) * 20) / 20;
      preview(setValues(clip.id, { time: { [side]: fade } }));
      return { note: `${side === 'fadeIn' ? 'Fade in' : 'Fade out'} ${secondsText(fade)}` };
    },
    label: () => `Changed the ${side === 'fadeIn' ? 'fade in' : 'fade out'} of ${clip.name}`,
  };
}
