/**
 * Lets things in the 3D scene glide to their new place. The engine sends a handful of small frames from the old shot
 * to the new one, right before the record that names the new shot. The old shot is held while they play, then the new
 * one comes in underneath the last frame and the frames fade away.
 */
import { createEffect, createRoot, createSignal, on, untrack } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { prefersReducedMotion } from '../../motion/reducedMotion';
import { onCreativePush } from './adapter';
import { focus } from './director';
import { loadImage } from './images';
import { isRunning, selectedCreative } from './state';
import { hasLayers } from './view';

/** ms each frame takes to become the next. */
export const frameTime = 75;
/** How long the new shot takes to dissolve in underneath the frames. */
const dissolveTime = 520;
const highlightTime = 1_600;
/** The record follows the frames at once; if it does not, the scene must not stay stuck on the old shot. */
const recordPatience = 3_000;

export interface SceneMotion {
  images: HTMLImageElement[];
  /** performance.now() of the first frame. */
  start: number;
}

const [motion, setMotion] = createSignal<SceneMotion>();
const [held, setHeld] = createSignal<string>();
const [highlight, setHighlight] = createSignal<string[]>([]);
export { motion, highlight };

/** The shot to show: the old one while frames play. */
export const shotFile = (creative: Creative): string | undefined => held() ?? creative.sceneShot?.frame;

/** The agent is working in the scene rather than on the layers. */
export function sceneActive(creative: Creative): boolean {
  if (!isRunning(creative) || focus()) return false;
  return !!motion() || !!held() || !!creative.steps.at(-1)?.scene || !hasLayers(creative);
}

let turn = 0;
let highlightTimer = 0;

const wait = (time: number) => new Promise<void>(resolve => {
  window.setTimeout(resolve, time);
});

function pointOut(names: string[]): void {
  window.clearTimeout(highlightTimer);
  setHighlight(names);
  if (names.length) highlightTimer = window.setTimeout(() => setHighlight([]), highlightTime);
}

function reset(): void {
  turn += 1;
  setHeld(undefined);
  setMotion(undefined);
  pointOut([]);
}

async function decode(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

/** Waits until the record names another shot than the one on screen. */
async function nextShot(id: string, shown: string): Promise<string | undefined> {
  const until = performance.now() + recordPatience;
  while (performance.now() < until) {
    const creative = selectedCreative();
    if (creative?.id !== id) return undefined;
    const file = creative.sceneShot?.frame;
    if (file && file !== shown) return file;
    await wait(50);
  }
  return undefined;
}

async function play(creative: Creative, frames: string[], changed: string[]): Promise<void> {
  const shown = shotFile(creative);
  if (!shown) return;
  turn += 1;
  const current = turn;
  setHeld(shown);
  try {
    const images = await Promise.all(frames.map(decode));
    if (current !== turn) return;
    setMotion({
      images,
      start: performance.now(),
    });
    await wait((images.length - 1) * frameTime);
    if (current !== turn) return;
    pointOut(changed);
    const next = await nextShot(creative.id, shown);
    if (next) await decode(await loadImage({ id: creative.id, file: next }));
    if (current !== turn) return;
    setHeld(undefined);
    await wait(dissolveTime);
  } catch {
    // A frame that cannot be drawn: the new shot simply dissolves in.
  }
  if (current !== turn) return;
  setHeld(undefined);
  setMotion(undefined);
}

onCreativePush(push => {
  if (push.type !== 'creativeSceneMotion') return;
  const creative = selectedCreative();
  if (creative?.id !== push.id || push.frames.length < 2) return;
  if (document.hidden || prefersReducedMotion()) return;
  void play(creative, push.frames, push.changed);
});

createRoot(() => {
  createEffect(on(() => {
    const creative = selectedCreative();
    return [creative?.id, creative?.sceneShot?.at] as const;
  }, ([id, at], previous) => {
    if (id !== previous?.[0]) {
      reset();
      return;
    }
    // Changed without frames to watch: still say what is different.
    if (at !== previous?.[1] && !untrack(held) && !untrack(motion)) {
      pointOut(untrack(() => [...(selectedCreative()?.sceneShot?.changed ?? [])]));
    }
  }));
});
