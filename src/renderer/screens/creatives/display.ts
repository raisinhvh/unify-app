/**
 * The picture of the chosen creative as it is on screen right now, which is not always the engine's record:
 *
 *   shown     the record, or a little behind it while the agent's changes are acted out (director.ts)
 *   pending   the user's changes that were sent and are not in `shown` yet
 *   live      the change of the gesture in progress
 *
 * `picture()` is the plain result for drawing. `layers` and `effects` are the same as a store, so that a slider being
 * dragged only redraws the numbers that depend on it.
 */
import { batch, createSignal } from 'solid-js';
import { createStore, reconcile, unwrap } from 'solid-js/store';
import { applyChanges, type Effect, type Layer, type Picture, type PictureChange } from '@engine/creatives/picture';
import { selectedCreative } from './state';
import { isFading } from './tween';

export interface PendingEdit {
  changes: PictureChange[];
  at: number;
  /** The engine said yes. */
  done: boolean;
  /** How many records had arrived when it was sent. */
  records: number;
}

const [picture, setPicture] = createSignal<Picture>();
const [store, setStore] = createStore<{ layers: Layer[]; effects: Effect[]; yours: Record<string, number> }>({
  layers: [],
  effects: [],
  yours: {},
});
/** Something is moving: a gesture or the agent's work. Drawing may be coarser meanwhile. */
const [busy, setBusy] = createSignal(false);

export { busy, picture, setBusy, store as display };

let shown: Picture | undefined;
let pending: PendingEdit[] = [];
let live: PictureChange[] = [];
let records = 0;

export const shownPicture = (): Picture | undefined => shown;
export const liveChanges = (): PictureChange[] => live;
export const findLayer = (id: string | undefined): Layer | undefined => store.layers.find(layer => layer.id === id);

/** What does not fit any more, because the layer is gone or the change is already in, is skipped. */
export function applyLoosely(before: Picture, changes: readonly PictureChange[], at: number): Picture {
  let current = before;
  for (const change of changes) {
    try {
      current = applyChanges(current, [change], { by: 'user', at });
    } catch {
      // Nothing to do: see above.
    }
  }
  return current;
}

function refresh(): void {
  let current = shown;
  if (current) {
    for (const edit of pending) current = applyLoosely(current, edit.changes, edit.at);
    if (live.length) current = applyLoosely(current, live, Date.now());
  }
  batch(() => {
    setPicture(current);
    // The store changes its objects in place, so it gets its own.
    const own = structuredClone({
      layers: current?.layers.filter(layer => !isFading(layer)) ?? [],
      effects: current?.effects ?? [],
      yours: current?.yours ?? {},
    });
    setStore('layers', reconcile(own.layers, { key: 'id' }));
    setStore('effects', reconcile(own.effects, { key: 'id' }));
    setStore('yours', reconcile(own.yours));
  });
}

export function setShown(next: Picture | undefined): void {
  shown = next;
  refresh();
}

export function setLive(changes: PictureChange[]): void {
  live = changes;
  refresh();
}

/** The engine's record as it is now, safe to keep. */
export function recordPicture(): Picture | undefined {
  const current = selectedCreative()?.picture;
  return current && structuredClone(unwrap(current));
}

export function countRecord(): void {
  records += 1;
}

/** `shown` catches up with the record: what the engine took in does not have to be laid over it any more. */
export function showRecord(): void {
  pending = pending.filter(edit => !edit.done || edit.records === records);
  setShown(recordPicture());
}

export function addPending(changes: PictureChange[]): PendingEdit {
  const edit: PendingEdit = {
    changes,
    at: Date.now(),
    done: false,
    records,
  };
  pending = [...pending, edit];
  live = [];
  refresh();
  return edit;
}

export function dropPending(edit: PendingEdit): void {
  if (!pending.includes(edit)) return;
  pending = pending.filter(item => item !== edit);
  refresh();
}

/** Another creative was chosen. */
export function resetDisplay(): void {
  pending = [];
  live = [];
  setBusy(false);
  setShown(recordPicture());
}
