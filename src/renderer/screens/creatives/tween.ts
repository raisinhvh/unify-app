/**
 * The pictures in between two pictures: numbers run, colours blend, and what cannot run (new pixels, another place in
 * the list, another track) dissolves. A video's clips also run on the timeline: start, length, sound and movement.
 * Nothing here knows who made the change or how long it takes.
 *
 *   const tween = tweenChange(picture, change, context);   tween.at(0.5)   tween.after
 */
import {
  applyChanges,
  EFFECTS,
  type ChangeContext,
  type ClipTime,
  type Effect,
  type FillContent,
  type Layer,
  type LayerPlacement,
  type Picture,
  type PictureChange,
} from '@engine/creatives/picture';

/** The end of the id of a layer that is only there while it dissolves. Lists and pointers leave these out. */
const fadingEnd = '~old';

export const isFading = (layer: { id: string }): boolean => layer.id.endsWith(fadingEnd);

/** 0..1 while a clip comes, goes or changes its track, so the timeline can fade it. */
export const presenceOf = (layer: object): number => (layer as { presence?: number }).presence ?? 1;

export const mix = (from: number, to: number, t: number): number => from + (to - from) * t;

/** Starts and lands softly, like a hand on a slider. */
export const ease = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

export function mixColor(from: string, to: string, t: number): string {
  if (from === to) return to;
  const channels = [1, 3, 5].map(index => Math.round(mix(
    parseInt(from.slice(index, index + 2), 16),
    parseInt(to.slice(index, index + 2), 16),
    t,
  )).toString(16).padStart(2, '0'));
  return `#${channels.join('')}`;
}

/** Turns the short way round. */
function mixRotation(from: number, to: number, t: number): number {
  const turn = ((to - from) % 360 + 540) % 360 - 180;
  return from + turn * t;
}

function mixPlacement(from: LayerPlacement, to: LayerPlacement, t: number): LayerPlacement {
  return {
    x: mix(from.x, to.x, t),
    y: mix(from.y, to.y, t),
    width: mix(from.width, to.width, t),
    height: mix(from.height, to.height, t),
    rotation: mixRotation(from.rotation, to.rotation, t),
    flip: t < 0.5 ? from.flip : to.flip,
  };
}

function mixFill(from: FillContent, to: FillContent, t: number): FillContent {
  const blends = from.to !== undefined || to.to !== undefined;
  return {
    type: 'fill',
    color: mixColor(from.color, to.color, t),
    ...(blends ? { to: mixColor(from.to ?? from.color, to.to ?? to.color, t) } : {}),
    angle: mix(from.angle, to.angle, t),
  };
}

/** The same effect, changing nothing. */
function atRest(effect: Effect): Effect {
  const values = Object.fromEntries(Object.entries(EFFECTS[effect.type].fields).map(([key, field]) => [
    key,
    Math.max(field.min, Math.min(field.max, field.neutral)),
  ]));
  return { ...effect, values };
}

function mixEffect(from: Effect | undefined, to: Effect | undefined, t: number): Effect {
  const start = from?.on ? from : atRest(from ?? to!);
  const end = to?.on ? to : atRest(to ?? from!);
  const values = Object.fromEntries(Object.keys(end.values).map(key => [
    key,
    mix(start.values[key] ?? end.values[key], end.values[key], t),
  ]));
  return {
    ...end,
    on: !!(from?.on || to?.on),
    values,
    ...(end.color ? { color: mixColor(start.color ?? end.color, end.color, t) } : {}),
  };
}

/** Puts what is no longer in `next` back where it was in `before`. */
function withLeaving<T>(before: readonly T[], next: readonly T[], id: (item: T) => string, leaves: (item: T) => boolean): T[] {
  const merged = [...next];
  before.forEach((item, index) => {
    if (!leaves(item)) return;
    let place = 0;
    for (let back = index - 1; back >= 0; back--) {
      const at = merged.findIndex(other => id(other) === id(before[back]));
      if (at >= 0) {
        place = at + 1;
        break;
      }
    }
    merged.splice(place, 0, item);
  });
  return merged;
}

function mixEffects(before: readonly Effect[], after: readonly Effect[], t: number): Effect[] {
  const has = (list: readonly Effect[], id: string) => list.find(item => item.id === id);
  return withLeaving(before, after, item => item.id, item => !has(after, item.id))
    .map(item => {
      const from = has(before, item.id);
      const to = has(after, item.id);
      return from === to ? item : mixEffect(from, to, t);
    });
}

const shownOpacity = (layer: Layer): number => (layer.hidden ? 0 : layer.opacity);
const faded = (layer: Layer, share: number): Layer => {
  const part = Math.max(0, Math.min(1, share));
  return { ...layer, opacity: layer.opacity * part, ...(layer.time ? { presence: part } : {}) };
};
const fileOf = (layer: Layer): string => (layer.content.type === 'fill' ? 'fill' : layer.content.file);

function mixTime(from: ClipTime, to: ClipTime, t: number): ClipTime {
  const run = (a: number, b: number) => mix(a, b, t);
  return {
    ...to,
    start: run(from.start, to.start),
    length: run(from.length, to.length),
    from: run(from.from, to.from),
    volume: run(from.volume, to.volume),
    fadeIn: run(from.fadeIn, to.fadeIn),
    fadeOut: run(from.fadeOut, to.fadeOut),
    enter: { ...to.enter, length: run(from.enter.length, to.enter.length) },
    leave: { ...to.leave, length: run(from.leave.length, to.leave.length) },
    // Keys run only when each has a partner.
    keys: from.keys.length !== to.keys.length ? to.keys : to.keys.map((key, index) => {
      const old = from.keys[index];
      return {
        ...key,
        at: run(old.at, key.at),
        x: run(old.x, key.x),
        y: run(old.y, key.y),
        scale: run(old.scale, key.scale),
        rotation: run(old.rotation, key.rotation),
        opacity: run(old.opacity, key.opacity),
      };
    }),
  };
}

function mixLayer(from: Layer, to: Layer, t: number): Layer {
  const { content } = to;
  return {
    ...to,
    ...(from.time && to.time ? { time: mixTime(from.time, to.time, t) } : {}),
    placement: mixPlacement(from.placement, to.placement, t),
    crop: {
      left: mix(from.crop.left, to.crop.left, t),
      top: mix(from.crop.top, to.crop.top, t),
      right: mix(from.crop.right, to.crop.right, t),
      bottom: mix(from.crop.bottom, to.crop.bottom, t),
    },
    content: content.type === 'fill' && from.content.type === 'fill' ? mixFill(from.content, content, t) : content,
    opacity: mix(shownOpacity(from), shownOpacity(to), t),
    hidden: from.hidden && to.hidden,
    effects: mixEffects(from.effects, to.effects, t),
  };
}

/** `dissolving` are layers that change place in the list: they fade out below while they fade in above. */
export function mixPictures(before: Picture, after: Picture, t: number, dissolving: readonly string[] = []): Picture {
  if (t <= 0) return before;
  if (t >= 1) return after;
  const old = new Map(before.layers.map(layer => [layer.id, layer]));
  const kept = new Set(after.layers.map(layer => layer.id));
  const dissolves = (from: Layer, to: Layer) => (
    fileOf(from) !== fileOf(to) || from.blend !== to.blend || from.time?.track !== to.time?.track || dissolving.includes(to.id)
  );
  const arriving = Math.min(1, t * 2);
  const leaving = Math.min(1, 2 - t * 2);

  const next = after.layers.flatMap(to => {
    const from = old.get(to.id);
    if (!from) return [faded(to, t)];
    if (!dissolves(from, to)) return [mixLayer(from, to, t)];
    const ghost = { ...faded(from, leaving), id: `${from.id}${fadingEnd}` };
    return dissolving.includes(to.id) ? [faded(to, arriving)] : [ghost, faded(to, arriving)];
  });
  const gone = before.layers.map(layer => {
    if (!kept.has(layer.id)) return faded(layer, 1 - t);
    return dissolving.includes(layer.id) ? { ...faded(layer, leaving), id: `${layer.id}${fadingEnd}` } : layer;
  });
  return {
    ...after,
    layers: withLeaving(gone, next, layer => layer.id, layer => !kept.has(layer.id)),
    effects: mixEffects(before.effects, after.effects, t),
  };
}

export interface ChangeTween {
  after: Picture;
  at(t: number): Picture;
}

/** One change as something that takes time. Throws like applyChanges when it does not fit the picture. */
export function tweenChange(before: Picture, change: PictureChange, context: ChangeContext): ChangeTween {
  const after = applyChanges(before, [change], context);
  const dissolving = change.do === 'order' ? [change.layer] : [];
  return {
    after,
    at: t => mixPictures(before, after, t, dissolving),
  };
}
