/**
 * The moments of a video. `frameAt` turns its clips into the still picture of one frame, which compose.ts draws like any
 * other, so the preview, the agent's view and the export are always the same. The rest works out the changes of common
 * edits. Pure: the engine, the export worker and the screen all run this file.
 *
 * Everything is counted in whole frames here, because two clips that touch must never both miss or both hold a frame.
 */
import { newTime } from './picture';
import type { ClipTime, Ease, Effect, Layer, LayerContent, MotionKey, Passage, Picture, PictureChange } from './picture';

interface Size {
  width: number;
  height: number;
}

/** A layer that has a time. */
export type Clip = Layer & { time: ClipTime };

export const isClip = (layer: Layer): layer is Clip => layer.time !== undefined;

export const isSound = (content: LayerContent): boolean => content.type === 'audio';

export const clipsOf = (picture: Picture): Clip[] => picture.layers.filter(isClip);

/* Frames ----------------------------------------------------------------------------------------------------- */

export const toFrame = (seconds: number, fps: number): number => Math.round(seconds * fps);

/** A time on a whole frame. */
export const snapped = (seconds: number, fps: number): number => toFrame(seconds, fps) / fps;

export const firstFrame = (time: ClipTime, fps: number): number => toFrame(time.start, fps);

/** The frame after the last one; a clip has at least one. */
export const endFrame = (time: ClipTime, fps: number): number =>
  Math.max(firstFrame(time, fps) + 1, toFrame(time.start + time.length, fps));

/** How long the video is: until the end of the last clip that is not hidden. */
export function videoFrames(picture: Picture, fps: number): number {
  return clipsOf(picture).reduce((last, clip) => clip.hidden ? last : Math.max(last, endFrame(clip.time, fps)), 0);
}

/* Movement --------------------------------------------------------------------------------------------------- */

const EASED: Record<Ease, (part: number) => number> = {
  linear: part => part,
  smooth: part => part * part * (3 - 2 * part),
  in: part => part * part * part,
  out: part => 1 - (1 - part) ** 3,
  hold: () => 0,
};

export type Motion = Omit<MotionKey, 'at' | 'ease'>;

const AT_REST: Motion = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };

/** Where the keys put a clip `at` seconds after its start. */
export function motionAt(keys: readonly MotionKey[], at: number): Motion {
  if (!keys.length) return AT_REST;
  const next = keys.findIndex(key => key.at > at);
  if (next === 0) return keys[0];
  if (next < 0) return keys[keys.length - 1];
  const from = keys[next - 1];
  const to = keys[next];
  const part = EASED[from.ease]((at - from.at) / (to.at - from.at));
  const between = (key: keyof Motion): number => from[key] + (to[key] - from[key]) * part;
  return { x: between('x'), y: between('y'), scale: between('scale'), rotation: between('rotation'), opacity: between('opacity') };
}

/** Half the size of a layer's box as it stands in the frame, turned. */
function reachOf({ placement }: Layer): { x: number; y: number } {
  const angle = placement.rotation * Math.PI / 180;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  return {
    x: (placement.width * cos + placement.height * sin) / 2,
    y: (placement.width * sin + placement.height * cos) / 2,
  };
}

function scaleBy(layer: Layer, by: number): void {
  layer.placement.width *= by;
  layer.placement.height *= by;
  layer.effects = layer.effects.map(effect => scaledEffect(effect, by));
}

/** An outline or shadow grows with its layer. */
function scaledEffect(effect: Effect, by: number): Effect {
  const lengths = ['size', 'x', 'y', 'blur', 'radius'];
  const values = Object.fromEntries(Object.entries(effect.values).map(([key, value]) => [key, lengths.includes(key) ? value * by : value]));
  return { ...effect, values };
}

/**
 * Changes a layer by how far a passage is: `shown` runs from 0 (not there) to 1 (fully there). Going out runs the same way
 * back, except that a slide goes on in its direction.
 */
function pass(layer: Layer, type: Passage['type'], shown: number, leaving: boolean, format: Size): void {
  if (shown >= 1 || type === 'cut') return;
  const eased = EASED.out(shown);
  const away = 1 - eased;
  const reach = reachOf(layer);
  const { placement } = layer;
  // Just far enough to be out of the frame, whatever the size of the layer.
  const pastRight = format.width - placement.x + reach.x;
  const pastLeft = -placement.x - reach.x;
  const pastBottom = format.height - placement.y + reach.y;
  const pastTop = -placement.y - reach.y;
  switch (type) {
    case 'fade':
      layer.opacity *= shown;
      return;
    case 'slideLeft':
      placement.x += (leaving ? pastLeft : pastRight) * away;
      return;
    case 'slideRight':
      placement.x += (leaving ? pastRight : pastLeft) * away;
      return;
    case 'slideUp':
      placement.y += (leaving ? pastTop : pastBottom) * away;
      return;
    case 'slideDown':
      placement.y += (leaving ? pastBottom : pastTop) * away;
      return;
    case 'rise':
      placement.y += (leaving ? -1 : 1) * format.height * 0.06 * away;
      layer.opacity *= eased;
      return;
    case 'zoom':
      // Larger than its place, so a full picture never shows an edge.
      scaleBy(layer, 1 + 0.25 * away);
      layer.opacity *= eased;
      return;
    case 'pop': {
      // Past its size and back, like something springy.
      const springy = 1 + 2.7 * (shown - 1) ** 3 + 1.7 * (shown - 1) ** 2;
      scaleBy(layer, Math.max(0.01, 0.5 + 0.5 * springy));
      layer.opacity *= Math.min(1, shown * 2.5);
      return;
    }
    case 'blur':
      layer.effects.push({ id: 'passage', type: 'blur', on: true, values: { radius: format.height * 0.05 * away } });
      layer.opacity *= eased;
      return;
  }
}

/* One frame -------------------------------------------------------------------------------------------------- */

/** A picture out of a recording that a frame needs. Compose asks for it by `key`. */
export interface SourceFrame {
  key: string;
  /** media/<uuid>.mp4 */
  file: string;
  /** Seconds into the recording, always inside it. */
  time: number;
  /** The clip it is for. */
  layer: string;
}

export interface Moment {
  /** Only still layers, in drawing order, with the ids of their clips. */
  picture: Picture;
  sources: SourceFrame[];
}

/** Fully covers the frame, so what is under it cannot be seen. */
function covers(layer: Layer, format: Size): boolean {
  const { content, placement } = layer;
  if (content.type === 'text' || placement.rotation % 180 !== 0) return false;
  return placement.x - placement.width / 2 <= 1 && placement.x + placement.width / 2 >= format.width - 1
    && placement.y - placement.height / 2 <= 1 && placement.y + placement.height / 2 >= format.height - 1;
}

/**
 * The clip that comes in right after this one on its track with a transition. This one then stays until that one is in,
 * unless it has its own way out.
 */
function followerOf(clip: Clip, clips: readonly Clip[], fps: number): Clip | undefined {
  if (clip.time.leave.type !== 'cut') return undefined;
  const end = endFrame(clip.time, fps);
  return clips.find(other => other !== clip && !other.hidden && other.time.track === clip.time.track
    && other.time.enter.type !== 'cut' && firstFrame(other.time, fps) === end);
}

function stillOf(clip: Clip, frame: number, fps: number, sources: SourceFrame[]): Layer {
  const { time: _time, ...rest } = structuredClone(clip);
  if (rest.content.type !== 'video') return rest;
  const { file, width, height, duration } = rest.content;
  const wanted = clip.time.from + (frame - firstFrame(clip.time, fps)) / fps * clip.time.speed;
  // Past the end of the recording its last picture stays.
  const time = Math.round(Math.max(0, Math.min(wanted, duration - 1 / fps)) * 1000) / 1000;
  const key = `${file}#${time}`;
  sources.push({ key, file, time, layer: clip.id });
  return { ...rest, content: { type: 'image', file: key, width, height } };
}

/** What the video shows at a frame. */
export function frameAt(picture: Picture, frame: number, fps: number, format: Size): Moment {
  const clips = clipsOf(picture).filter(clip => !clip.hidden && !isSound(clip.content));
  const sources: SourceFrame[] = [];
  const shown: { clip: Clip; layer: Layer }[] = [];
  for (const clip of clips) {
    const { time } = clip;
    const first = firstFrame(time, fps);
    const end = endFrame(time, fps);
    if (frame < first) continue;
    let under = 1;
    if (frame >= end) {
      const next = followerOf(clip, clips, fps);
      if (!next) continue;
      const entered = (frame - end) / Math.max(1, toFrame(Math.min(next.time.enter.length, next.time.length), fps));
      if (entered >= 1) continue;
      if (!covers(next, format)) under = 1 - entered;
    }
    const layer = stillOf(clip, frame, fps, sources);
    const motion = motionAt(time.keys, (frame - first) / fps);
    layer.placement.x += motion.x;
    layer.placement.y += motion.y;
    layer.placement.rotation += motion.rotation;
    if (motion.scale !== 1) scaleBy(layer, Math.max(0.001, motion.scale));
    layer.opacity *= motion.opacity * under;
    const entering = Math.max(1, toFrame(time.enter.length, fps));
    const leaving = Math.max(1, toFrame(time.leave.length, fps));
    pass(layer, time.enter.type, (frame - first) / entering, false, format);
    if (frame < end) pass(layer, time.leave.type, (end - frame) / leaving, true, format);
    shown.push({ clip, layer });
  }
  shown.sort((a, b) => a.clip.time.track - b.clip.time.track || a.clip.time.start - b.clip.time.start);
  return { picture: { ...picture, layers: shown.map(item => item.layer) }, sources };
}

/* Sound ------------------------------------------------------------------------------------------------------ */

export const hasSound = (layer: Layer): boolean =>
  layer.content.type === 'audio' || (layer.content.type === 'video' && layer.content.sound);

/** How loud a clip is, `at` seconds after its start: its volume with its fades. */
export function loudnessAt(time: ClipTime, at: number): number {
  if (at < 0 || at >= time.length) return 0;
  const rising = time.fadeIn > 0 ? Math.min(1, at / time.fadeIn) : 1;
  const falling = time.fadeOut > 0 ? Math.min(1, (time.length - at) / time.fadeOut) : 1;
  return time.volume * rising * falling;
}

/* Places ----------------------------------------------------------------------------------------------------- */

const sameRow = (first: Clip, second: Clip): boolean =>
  first.time.track === second.time.track && isSound(first.content) === isSound(second.content);

/** Clips that lie over each other on one track. Only the later one can be seen. */
export function overlaps(picture: Picture, fps: number): [Clip, Clip][] {
  const clips = clipsOf(picture).filter(clip => !clip.hidden).sort((a, b) => a.time.start - b.time.start);
  const found: [Clip, Clip][] = [];
  clips.forEach((clip, index) => {
    for (const later of clips.slice(index + 1)) {
      if (firstFrame(later.time, fps) >= endFrame(clip.time, fps)) break;
      if (sameRow(clip, later)) found.push([clip, later]);
    }
  });
  return found;
}

/** True when nothing else lies on that part of the track. */
export function isFree(picture: Picture, sound: boolean, track: number, start: number, length: number, fps: number, except: readonly string[] = []): boolean {
  const wanted = newTime(start, length, track);
  const first = firstFrame(wanted, fps);
  const end = endFrame(wanted, fps);
  return !clipsOf(picture).some(clip => !except.includes(clip.id) && clip.time.track === track && isSound(clip.content) === sound
    && firstFrame(clip.time, fps) < end && endFrame(clip.time, fps) > first);
}

/** The lowest track from `least` up that is free there. */
export function freeTrack(picture: Picture, sound: boolean, start: number, length: number, fps: number, least = 0): number {
  let track = least;
  while (!isFree(picture, sound, track, start, length, fps)) track++;
  return track;
}

/** Where the last clip of a track ends, in seconds. */
export function trackEnd(picture: Picture, sound: boolean, track: number): number {
  return clipsOf(picture).reduce((end, clip) =>
    clip.time.track === track && isSound(clip.content) === sound ? Math.max(end, clip.time.start + clip.time.length) : end, 0);
}

/* Edits ------------------------------------------------------------------------------------------------------ */

const shiftKeys = (keys: readonly MotionKey[], by: number): MotionKey[] => keys.map(key => ({ ...key, at: key.at + by }));

/** What moving one end of a clip to a frame sets. The picture under the other end, and the movement, stay where they are. */
export function trimmed(clip: Clip, edge: 'start' | 'end', frame: number, fps: number): Partial<ClipTime> {
  const { time, content } = clip;
  const first = firstFrame(time, fps);
  const end = endFrame(time, fps);
  const recorded = content.type === 'video' || content.type === 'audio' ? content.duration : undefined;
  if (edge === 'end') {
    const most = recorded === undefined ? Infinity : Math.max(end, first + Math.floor((recorded - time.from) / time.speed * fps + 0.001));
    return { length: (Math.min(most, Math.max(first + 1, frame)) - first) / fps };
  }
  const least = recorded === undefined ? 0 : Math.max(0, first - Math.floor(time.from / time.speed * fps + 0.001));
  const start = Math.min(end - 1, Math.max(least, frame));
  const moved = (start - first) / fps;
  return {
    start: start / fps,
    length: (end - start) / fps,
    ...(recorded === undefined ? {} : { from: Math.max(0, time.from + moved * time.speed) }),
    ...(time.keys.length ? { keys: shiftKeys(time.keys, -moved) } : {}),
  };
}

/** Cuts a clip in two at a frame. `id` is for the second half. Nothing when the frame is not inside the clip. */
export function splitClip(clip: Clip, frame: number, fps: number, id: string): PictureChange[] {
  const { time } = clip;
  const first = firstFrame(time, fps);
  const end = endFrame(time, fps);
  if (frame <= first || frame >= end) return [];
  const cut = { type: 'cut', length: 0 } as const;
  const second = trimmed(clip, 'start', frame, fps);
  return [
    { do: 'duplicate', layer: clip.id, id },
    {
      do: 'set',
      layer: clip.id,
      values: {
        time: {
          length: (frame - first) / fps,
          ...(time.fadeOut ? { fadeOut: 0 } : {}),
          ...(time.leave.type === 'cut' ? {} : { leave: cut }),
        },
      },
    },
    {
      do: 'set',
      layer: id,
      values: {
        time: {
          ...second,
          ...(time.fadeIn ? { fadeIn: 0 } : {}),
          ...(time.enter.type === 'cut' ? {} : { enter: cut }),
        },
      },
    },
  ];
}

/** A copy right after the clip when there is room, else above it at the same time. */
export function duplicateClip(picture: Picture, clip: Clip, fps: number, id: string): PictureChange[] {
  const { start, length, track } = clip.time;
  const sound = isSound(clip.content);
  const after = endFrame(clip.time, fps) / fps;
  const time = isFree(picture, sound, track, after, length, fps)
    ? { start: after }
    : { track: freeTrack(picture, sound, start, length, fps, track + 1) };
  return [
    { do: 'duplicate', layer: clip.id, id },
    { do: 'set', layer: id, values: { time } },
  ];
}

/**
 * Closes the empty part of a track that `frame` lies in. Everything after it on every track moves along, so sounds and
 * titles stay with their pictures; if that would push clips of another track into each other, only this track moves.
 */
export function closeGap(picture: Picture, sound: boolean, track: number, frame: number, fps: number): PictureChange[] {
  const clips = clipsOf(picture);
  const row = clips.filter(clip => clip.time.track === track && isSound(clip.content) === sound);
  if (row.some(clip => firstFrame(clip.time, fps) <= frame && endFrame(clip.time, fps) > frame)) return [];
  const before = row.reduce((end, clip) => endFrame(clip.time, fps) <= frame ? Math.max(end, endFrame(clip.time, fps)) : end, 0);
  const after = row.reduce((start, clip) => firstFrame(clip.time, fps) > frame ? Math.min(start, firstFrame(clip.time, fps)) : start, Infinity);
  const gap = after - before;
  if (!Number.isFinite(gap) || gap <= 0) return [];
  const later = clips.filter(clip => firstFrame(clip.time, fps) >= after);
  const collides = later.some(clip => clips.some(other => !later.includes(other) && sameRow(clip, other)
    && endFrame(other.time, fps) > firstFrame(clip.time, fps) - gap));
  return (collides ? later.filter(clip => row.includes(clip)) : later)
    .map(clip => ({ do: 'set', layer: clip.id, values: { time: { start: (firstFrame(clip.time, fps) - gap) / fps } } }));
}
