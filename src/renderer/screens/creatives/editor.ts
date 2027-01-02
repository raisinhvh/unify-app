/**
 * The user's side of the editor: what is selected, and how a change gets from the hand to the engine.
 *
 *   begin(layer)        the pointer takes hold; the agent's work on that layer is finished at once
 *   preview(changes)    shown right away, nothing is sent
 *   commit(label)       one request with the last preview, which is one undo step
 *   edit(label, ...)    the three in one, for a click
 *
 * A change stays on screen until the engine's record holds it. When the engine refuses it, it is taken back and the
 * notice says why.
 */
import { createEffect, createRoot, createSignal, on, untrack } from 'solid-js';
import { unwrap } from 'solid-js/store';
import {
  applyChanges,
  type Effect,
  type EffectType,
  EFFECTS,
  type Layer,
  type LayerPlacement,
  type LayerValues,
  MAX_LAYER_NAME,
  type Picture,
  type PictureChange,
} from '@engine/creatives/picture';
import { duplicateClip, isClip } from '@engine/creatives/timeline';
import type { TextValues } from '@engine/creatives/types';
import { creativeRequest } from './adapter';
import { guided, hold, letGo, setGuided, snapToRecord } from './director';
import {
  addPending,
  display,
  dropPending,
  findLayer,
  liveChanges,
  picture,
  setBusy,
  setLive,
} from './display';
import { fps, frame, isVideo } from './player';
import { attempt, report, selectedCreative } from './state';

/** The list's last entry: effects on the finished picture. */
export const wholePicture = 'picture';

/** A layer id, `wholePicture`, or nothing. */
const [selection, setSelection] = createSignal<string>();
const [openEffect, setOpenEffect] = createSignal<string>();
const [cropping, setCropping] = createSignal(false);
/** Asks the inspector to take the keyboard for the words of this layer. */
const [writing, setWriting] = createSignal<string>();
/** The layer whose name is being written. */
const [renaming, setRenaming] = createSignal<string>();
export { cropping, openEffect, renaming, selection, setCropping, setOpenEffect, setRenaming, setWriting, writing };

const nudgeDelay = 500;
const typingDelay = 450;
/** The record follows the engine's yes at once; this is only for when it never comes. */
const recordPatience = 1_500;

export const selectedLayer = (): Layer | undefined => findLayer(selection());
/** What a change is made on: undefined is the whole picture. */
export type Target = string | undefined;
export const isMine = (): boolean => selection() !== undefined;
/** The entry whose settings are open: the user's choice, or else what the agent worked on last. */
export const openEntry = (): string | undefined => {
  const mine = selection();
  if (mine !== undefined) return mine;
  const theirs = guided();
  return theirs && (theirs.layer ?? wholePicture);
};
export const shownEffect = (): string | undefined => (isMine() ? openEffect() : guided()?.effect ?? openEffect());

export function select(entry: string | undefined): void {
  if (selection() === entry && entry !== undefined) return;
  flush();
  setCropping(false);
  setSelection(entry);
  setOpenEffect(undefined);
  setGuided(undefined);
}

/* One gesture ------------------------------------------------------------------------------------------------- */

interface Gesture {
  creative: string;
  before: Picture;
}

let gesture: Gesture | undefined;
let nudging = 0;

export function begin(target?: Target): void {
  if (gesture) flush();
  const creative = selectedCreative();
  if (!creative) return;
  hold(target);
  setBusy(true);
  const before = picture();
  if (before) gesture = { creative: creative.id, before };
}

const targetOf = (changes: readonly PictureChange[]): Target => {
  const change = changes[0];
  if (!change) return undefined;
  return change.do === 'add' ? change.layer.id : change.layer;
};

/** False once the gesture was given up, by Escape or by choosing something else. */
export const isHeld = (): boolean => !!gesture;

export function preview(changes: PictureChange[]): void {
  if (!gesture) begin(targetOf(changes));
  setLive(plain(changes));
}

function end(): void {
  gesture = undefined;
  window.clearTimeout(nudging);
  nudging = 0;
  letGo();
  setBusy(false);
}

export function cancel(): void {
  if (!gesture) return;
  setLive([]);
  end();
}

export function commit(label: string): void {
  if (!gesture) return;
  const { creative, before } = gesture;
  const changes = liveChanges();
  if (!changes.length || !differs(before, changes)) setLive([]);
  else send(creative, label, changes);
  end();
}

export function edit(label: string, changes: PictureChange[]): void {
  if (gesture) flush();
  begin(targetOf(changes));
  if (!gesture) return;
  setLive(plain(changes));
  commit(label);
}

const plain = (changes: PictureChange[]): PictureChange[] => structuredClone(changes.map(change => unwrapDeep(change)));

/** Values taken from the store are proxies, which cannot be copied or posted. */
function unwrapDeep<T>(value: T): T {
  if (Array.isArray(value)) return value.map(unwrapDeep) as T;
  if (value && typeof value === 'object') {
    const raw = unwrap(value) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(raw).map(([key, item]) => [key, unwrapDeep(item)])) as T;
  }
  return value;
}

/** False for a drag that came back to where it started. */
function differs(before: Picture, changes: readonly PictureChange[]): boolean {
  const look = (current: Picture) => JSON.stringify(current, (key, value) => (key === 'yours' || key === 'deleted' ? undefined : value));
  try {
    return look(before) !== look(applyChanges(before, changes, { by: 'user', at: Date.now() }));
  } catch {
    return false;
  }
}

function send(creative: string, label: string, changes: PictureChange[]): void {
  const pending = addPending(changes);
  creativeRequest('creativeEdit', {
    id: creative,
    label,
    changes,
  }).then(() => {
    pending.done = true;
    window.setTimeout(() => dropPending(pending), recordPatience);
  }, error => {
    dropPending(pending);
    report(error);
  });
}

/** Sends what is still waiting for the next key. */
export function flush(): void {
  flushText();
  if (nudging) commit(nudgeLabel);
}

/* What the controls do ---------------------------------------------------------------------------------------- */

const nameOf = (id: Target): string => findLayer(id)?.name ?? 'the whole picture';

export const setValues = (layer: string, values: LayerValues): PictureChange[] => [{ do: 'set', layer, values }];

export function effectsOf(target: Target): Effect[] {
  return target === undefined ? display.effects : findLayer(target)?.effects ?? [];
}

/** The whole effect with some of it changed, which is how the engine wants it. */
export function effectChange(target: Target, id: string, change: Partial<Pick<Effect, 'on' | 'values' | 'color'>>): PictureChange[] {
  const effect = effectsOf(target).find(item => item.id === id);
  if (!effect) return [];
  return [{
    do: 'effect',
    ...(target === undefined ? {} : { layer: target }),
    effect: {
      ...effect,
      ...change,
      values: { ...effect.values, ...change.values },
    },
  }];
}

export function addEffect(target: Target, type: EffectType): void {
  const id = crypto.randomUUID();
  const spec = EFFECTS[type];
  edit(`Added ${spec.label.toLowerCase()} to ${nameOf(target)}`, [{
    do: 'effect',
    ...(target === undefined ? {} : { layer: target }),
    effect: {
      id,
      type,
      on: true,
      values: Object.fromEntries(Object.entries(spec.fields).map(([key, field]) => [key, field.start])),
      ...(spec.color ? { color: spec.color } : {}),
    },
  }]);
  setOpenEffect(id);
}

export function removeEffect(target: Target, effect: Effect): void {
  edit(`Removed ${EFFECTS[effect.type].label.toLowerCase()} from ${nameOf(target)}`, [{
    do: 'removeEffect',
    ...(target === undefined ? {} : { layer: target }),
    effect: effect.id,
  }]);
}

export function removeLayer(id: string): void {
  edit(`Deleted ${nameOf(id)}`, [{ do: 'remove', layer: id }]);
}

export function duplicateLayer(id: string): void {
  const copy = crypto.randomUUID();
  const current = picture();
  const clip = current?.layers.find(layer => layer.id === id);
  const changes: PictureChange[] = current && clip && isClip(clip)
    ? duplicateClip(current, clip, fps(), copy)
    : [{ do: 'duplicate', layer: id, id: copy }];
  const name = current && clip ? nextName(current, clip.name) : undefined;
  edit(`Duplicated ${nameOf(id)}`, name ? [...changes, ...setValues(copy, { name })] : changes);
  select(copy);
}

/** A copy of "Sparks 2" is "Sparks 3". Without a number at the end the engine finds the name itself. */
function nextName(current: Picture, name: string): string | undefined {
  const [, words, number] = /^(.*\S) (\d{1,4})$/.exec(name) ?? [];
  if (!words || !number) return undefined;
  const taken = new Set(current.layers.map(layer => layer.name.toLowerCase()));
  let next = Number(number) + 1;
  while (taken.has(`${words} ${next}`.toLowerCase())) next += 1;
  return `${words} ${next}`.length <= MAX_LAYER_NAME ? `${words} ${next}` : undefined;
}

/** `index` from the bottom, in the list without this layer. */
export function orderLayer(id: string, index: number): void {
  edit(`Moved ${nameOf(id)} in the list`, [{ do: 'order', layer: id, index }]);
}

export const bringToFront = (id: string): void => orderLayer(id, display.layers.length - 1);
export const sendToBack = (id: string): void => orderLayer(id, 0);

export function renameLayer(id: string, name: string): void {
  setRenaming(undefined);
  const clean = name.trim();
  if (clean && clean !== nameOf(id)) edit(`Renamed ${nameOf(id)}`, setValues(id, { name: clean }));
}

/* Arrow keys: a row of presses is one step to undo. */

let nudgeLabel = '';

export function nudge(layer: Layer, x: number, y: number): void {
  const placement: Partial<LayerPlacement> = { x: layer.placement.x + x, y: layer.placement.y + y };
  nudgeLabel = `Moved ${layer.name}`;
  if (!nudging) begin(layer.id);
  preview(setValues(layer.id, { placement }));
  window.clearTimeout(nudging);
  nudging = window.setTimeout(() => commit(nudgeLabel), nudgeDelay);
}

/* Words are drawn by the engine, so they go there a moment after the last letter. */

let typed: { creative: string; layer: string; text: TextValues } | undefined;
let typing = 0;

export function changeText(layer: string, text: TextValues, now = false): void {
  const creative = selectedCreative()?.id;
  if (!creative) return;
  if (typed && typed.layer !== layer) flushText();
  typed = {
    creative,
    layer,
    text: { ...typed?.text, ...text },
  };
  window.clearTimeout(typing);
  typing = window.setTimeout(flushText, now ? 0 : typingDelay);
}

function flushText(): void {
  window.clearTimeout(typing);
  const waiting = typed;
  typed = undefined;
  // Half written: an empty layer is refused, and the user is not done yet.
  if (!waiting || waiting.text.text?.trim() === '') return;
  void attempt(() => creativeRequest('creativeText', {
    id: waiting.creative,
    layer: waiting.layer,
    text: waiting.text,
  }));
}

/* Requests the engine answers with a layer -------------------------------------------------------------------- */

async function selectNew(request: Promise<string | undefined>): Promise<void> {
  const creative = selectedCreative()?.id;
  await attempt(async () => {
    const id = await request;
    if (id && selectedCreative()?.id === creative) select(id);
  });
}

/** In a video, new things start at the playhead. */
const placeInTime = (): { at?: number } => (isVideo() ? { at: frame() / fps() } : {});

export function addText(): void {
  const creative = selectedCreative();
  if (!creative) return;
  void selectNew(creativeRequest('creativeText', {
    id: creative.id,
    text: { text: 'Your text' },
    ...placeInTime(),
  }));
}

/** A picture, and for a video also a recording or a sound. Without a layer it is added on top. */
export function addImage(layer?: string): void {
  const creative = selectedCreative();
  if (!creative) return;
  void selectNew(creativeRequest('creativeAddImage', {
    id: creative.id,
    ...(layer ? { layer } : placeInTime()),
  }));
}

async function travel(type: 'creativeUndo' | 'creativeRedo'): Promise<void> {
  const creative = selectedCreative();
  if (!creative) return;
  flush();
  cancel();
  snapToRecord();
  await attempt(() => creativeRequest(type, { id: creative.id }));
}

export const undo = (): void => void travel('creativeUndo');
export const redo = (): void => void travel('creativeRedo');

/* Keeping up -------------------------------------------------------------------------------------------------- */

createRoot(() => {
  createEffect(on(() => selectedCreative()?.id, () => {
    flushText();
    if (gesture) end();
    setSelection(undefined);
    setOpenEffect(undefined);
    setRenaming(undefined);
    setCropping(false);
  }));
  // A layer that was there and is gone cannot stay selected. A new one may take a moment to arrive.
  createEffect(on(() => [selection(), !!selectedLayer()] as const, ([id, exists], previous) => {
    if (!id || id === wholePicture || exists) return;
    if (previous?.[0] === id && previous[1]) untrack(() => select(undefined));
  }));
});
