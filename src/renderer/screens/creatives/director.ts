/**
 * Acts out what the agent did, the way a person would do it in an editor: go to the layer, open the effect, move the
 * slider. The engine only says what changed (`creativeEdited`) and sends the result right after it. The agent knows
 * nothing of this and never waits for it.
 *
 *   select   the highlight glides to the layer, its row and effect open
 *   run      the value runs from old to new
 *   settle   a short rest before the next one
 *
 * In a video the playhead first travels to the clip, unless the user is busy with it: running, dragging, holding
 * something, or having pressed anything in the last seconds.
 *
 * The record is never more than about four seconds ahead: a long queue plays faster, a very long one is skipped. What
 * the user takes hold of is finished at once. At the end the picture on screen is the record itself.
 */
import { createEffect, createRoot, createSignal, on, untrack } from 'solid-js';
import { applyChanges, type ChangeContext, type Picture, type PictureChange } from '@engine/creatives/picture';
import { clipsOf, endFrame, firstFrame } from '@engine/creatives/timeline';
import { prefersReducedMotion } from '../../motion/reducedMotion';
import { onCreativePush } from './adapter';
import { countRecord, resetDisplay, setBusy, setShown, showRecord, shownPicture } from './display';
import { fps, frame as playhead, glideTo, isVideo, playing as videoRunning, scrubbing } from './player';
import { selectedCreative } from './state';
import { ease, tweenChange, type ChangeTween } from './tween';

/** ms */
const selectTime = 260;
const sameLayerTime = 150;
const runTime = 620;
const settleTime = 150;
const reducedRest = 500;
/** How long the highlight stays after the last step. */
const lingerTime = 1_100;
/** A queue longer than this plays faster, so the screen stays close to the record. */
const longestQueue = 3_500;
const fastest = 8;
/** Backs up each animation frame: windows that are covered stop getting them. */
const frameFallback = 120;
/** After the user pressed something, the playhead is theirs for this long. */
const usersOwn = 4_000;
/** The highlight waits for the playhead to arrive. */
const travelTime = 320;

/** Where the agent is working. Without a layer it is the whole picture. */
export interface Focus {
  layer?: string;
  effect?: string;
  label: string;
}

interface Step extends Focus {
  change: PictureChange;
}

interface Playing {
  step: Step;
  elapsed: number;
  select: number;
  run: number;
  settle: number;
  /** Made when the change starts to run, from the picture as it is then. */
  tween?: ChangeTween;
}

const [focus, setFocus] = createSignal<Focus>();
/** What the inspector shows while the user has nothing selected. Stays after the agent moved on. */
const [guided, setGuided] = createSignal<Focus>();
export { focus, guided, setGuided };

let queue: Step[] = [];
let playing: Playing | undefined;
/** creativeEdited arrived, the record that holds it did not yet. */
let recordExpected = false;
/** The layer the user is changing right now; 'picture' for the whole picture. */
let held: string | undefined;
let frame = 0;
let fallback = 0;
let lastTime = 0;
let lingering = 0;

const target = (change: PictureChange): string | undefined => {
  if (change.do === 'add') return change.layer.id;
  if (change.do === 'duplicate') return change.id;
  return change.layer;
};

const effectOf = (change: PictureChange): string | undefined => {
  if (change.do === 'effect') return change.effect.id;
  return change.do === 'removeEffect' || change.do === 'orderEffect' ? change.effect : undefined;
};

/** The engine already allowed it, so nothing the user set may stop it here. */
const context = (): ChangeContext => ({
  by: 'agent',
  at: Date.now(),
  noteAt: Infinity,
  replaceYours: true,
});

const stepTarget = (step: Step): string => step.layer ?? 'picture';

function timing(step: Step): Pick<Playing, 'select' | 'run' | 'settle'> {
  if (prefersReducedMotion()) return { select: 0, run: 0, settle: reducedRest };
  const arrives = step.change.do === 'add' || step.change.do === 'duplicate';
  const select = arrives ? 0 : focus()?.layer === step.layer && focus() ? sameLayerTime : selectTime;
  return { select, run: runTime, settle: settleTime };
}

function remaining(): number {
  const now = playing ? playing.select + playing.run + playing.settle - playing.elapsed : 0;
  return now + queue.length * (selectTime + runTime + settleTime);
}

function applied(picture: Picture, change: PictureChange): Picture {
  try {
    return applyChanges(picture, [change], context());
  } catch {
    // The record arrives in a moment and is right.
    return picture;
  }
}

function stopLoop(): void {
  cancelAnimationFrame(frame);
  window.clearTimeout(fallback);
  frame = 0;
}

function rest(): void {
  stopLoop();
  playing = undefined;
  setBusy(false);
  if (!recordExpected) showRecord();
  window.clearTimeout(lingering);
  lingering = window.setTimeout(() => setFocus(undefined), lingerTime);
}

/** Straight to the record, or as close as we can get until it arrives. */
export function snapToRecord(): void {
  const before = shownPicture();
  const left = [...(playing ? [playing.step] : []), ...queue];
  queue = [];
  if (recordExpected && before) {
    setShown(left.reduce((picture, step) => applied(picture, step.change), playing?.tween ? start(before) : before));
  }
  window.clearTimeout(lingering);
  rest();
}

/** The picture before the change that is running, which `shown` has already left behind. */
function start(current: Picture): Picture {
  return playing?.tween?.at(0) ?? current;
}

let pressedAt = -Infinity;
for (const type of ['pointerdown', 'keydown'] as const) {
  document.addEventListener(type, () => {
    pressedAt = performance.now();
  }, { capture: true });
}

/** Brings the playhead to the clip a step is about, if it may and has to. */
function showClip(step: Step): boolean {
  const before = shownPicture();
  if (!before || !step.layer || !isVideo() || videoRunning() || scrubbing() || held !== undefined
    || performance.now() - pressedAt < usersOwn) return false;
  const own = (picture: Picture) => clipsOf(picture).find(clip => clip.id === step.layer);
  const clip = own(applied(before, step.change)) ?? own(before);
  if (!clip) return false;
  const first = firstFrame(clip.time, fps());
  const end = endFrame(clip.time, fps());
  if (playhead() >= first && playhead() < end) return false;
  glideTo(first + Math.min(Math.round(fps() * 0.6), Math.floor((end - first) / 2)));
  return true;
}

function begin(step: Step): void {
  playing = { step, elapsed: 0, ...timing(step) };
  if (showClip(step) && !prefersReducedMotion()) playing.select = Math.max(playing.select, travelTime);
  window.clearTimeout(lingering);
  const next: Focus = {
    ...(step.layer ? { layer: step.layer } : {}),
    ...(step.effect ? { effect: step.effect } : {}),
    label: step.label,
  };
  setFocus(next);
  setGuided(next);
}

function finish(current: Playing): void {
  const picture = shownPicture();
  if (!picture) return;
  setShown(current.tween ? current.tween.after : applied(picture, current.step.change));
}

function tick(now: number): void {
  stopLoop();
  const passed = Math.min(64, Math.max(0, now - lastTime)) * Math.max(1, remaining() / longestQueue);
  lastTime = now;
  advance(passed);
  if (playing || queue.length) schedule();
  else rest();
}

function advance(passed: number): void {
  const picture = shownPicture();
  if (!picture) {
    queue = [];
    playing = undefined;
    return;
  }
  if (!playing) {
    const next = queue.shift();
    if (!next) return;
    if (stepTarget(next) === held) {
      // The pointer is on it: the user's hand is never moved.
      setShown(applied(picture, next.change));
      return;
    }
    begin(next);
  }
  const current = playing!;
  current.elapsed += passed;
  const ran = current.elapsed - current.select;
  if (ran < 0) return;
  if (!current.tween) {
    try {
      current.tween = tweenChange(picture, current.step.change, context());
    } catch {
      playing = undefined;
      return;
    }
  }
  if (ran >= current.run) {
    if (shownPicture() !== current.tween.after) setShown(current.tween.after);
  } else {
    setShown(current.tween.at(ease(ran / current.run)));
  }
  if (ran >= current.run + current.settle) playing = undefined;
}

function schedule(): void {
  if (frame) return;
  frame = requestAnimationFrame(tick);
  fallback = window.setTimeout(() => tick(performance.now()), frameFallback);
}

/** The user takes hold of a layer, or of the whole picture: what is still to come for it happens now. */
export function hold(layer: string | undefined): void {
  held = layer ?? 'picture';
  const last = queue.map(stepTarget).lastIndexOf(held);
  if (last < 0 && (!playing || stepTarget(playing.step) !== held)) return;
  if (playing) finish(playing);
  playing = undefined;
  for (const step of queue.splice(0, last + 1)) setShown(applied(shownPicture()!, step.change));
  setFocus(undefined);
  if (!queue.length) rest();
}

export function letGo(): void {
  held = undefined;
}

const isPlaying = (): boolean => !!playing || queue.length > 0;

function onEdited(label: string, changes: readonly PictureChange[]): void {
  recordExpected = true;
  queue.push(...changes.map(change => {
    const layer = target(change);
    const effect = effectOf(change);
    return {
      change,
      label,
      ...(layer ? { layer } : {}),
      ...(effect ? { effect } : {}),
    };
  }));
  if (document.hidden || !shownPicture() || remaining() / longestQueue > fastest) {
    snapToRecord();
    return;
  }
  setBusy(true);
  lastTime = performance.now();
  schedule();
}

function onRecord(): void {
  recordExpected = false;
  if (!isPlaying()) showRecord();
}

onCreativePush(push => {
  if (push.type === 'creativeEdited' && push.id === selectedCreative()?.id) onEdited(push.label, push.changes);
  if (push.type === 'creativeChanged' && push.creative.id === selectedCreative()?.id) {
    countRecord();
    onRecord();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden && isPlaying()) snapToRecord();
});

createRoot(() => {
  // Another creative, or the whole list was loaded again: no acting out, just the record.
  createEffect(on(() => [selectedCreative()?.id, selectedCreative()?.updatedAt] as const, ([id], previous) => {
    if (previous && previous[0] === id) {
      if (!isPlaying() && !recordExpected) untrack(showRecord);
      return;
    }
    stopLoop();
    queue = [];
    playing = undefined;
    recordExpected = false;
    held = undefined;
    setFocus(undefined);
    setGuided(undefined);
    untrack(resetDisplay);
  }));
});
