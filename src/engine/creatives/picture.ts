/**
 * The layers of a picture, and every change that can be made to them. The user and the agent edit this same record with
 * the same changes, and the picture is always composed from it (compose.ts), so nothing either of them did gets lost
 * when something is made again. Pure: the engine, the screen and the browser preview all run this file.
 *
 *   applyChanges(picture, changes, { by: 'user', at })   a new picture, or a readable error and nothing changed
 *
 * A value the user set is remembered in `yours`. The agent cannot change it until the user sent a later note, and then
 * only when it says it means to (`replaceYours`).
 *
 * A video is the same list: every layer also has `time` and is then a clip. What it looks like at one moment is worked out
 * in timeline.ts.
 */

/* The record ------------------------------------------------------------------------------------------------- */

/** In pixels of the format. x and y are the middle of the layer, so turning and resizing keep it in place. */
export interface LayerPlacement {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Degrees, clockwise. */
  rotation: number;
  /** Mirrored left to right. */
  flip: boolean;
}

/** The share of the source cut away on each side, 0..1. `placement` is the box of what is left. */
export interface LayerCrop {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Layer pictures live in the creative's folder as layers/<uuid>.png; `width` and `height` are the file's pixels. */
export interface ImageContent {
  type: 'image';
  file: string;
  width: number;
  height: number;
}

/** The engine draws the words to `file`, so every view shows the same letters. */
export interface TextContent {
  type: 'text';
  text: string;
  font: string;
  bold: boolean;
  /** Letter height in pixels of the format. */
  size: number;
  color: string;
  file: string;
  width: number;
  height: number;
}

/** One colour, or a straight blend from `color` to `to`. Angle 0 runs from top to bottom, 90 from right to left. */
export interface FillContent {
  type: 'fill';
  color: string;
  to?: string;
  angle: number;
}

/**
 * Moving pictures. `file` is media/<uuid>.mp4, a copy the screen can play; the export reads the original, which its sidecar
 * media/<uuid>.json names. `width` and `height` are the original's.
 */
export interface VideoContent {
  type: 'video';
  file: string;
  width: number;
  height: number;
  /** Seconds. */
  duration: number;
  /** It has a sound track. */
  sound: boolean;
}

/** Sound alone, as media/<uuid>.m4a. Its layer has a placement like any other, which means nothing. */
export interface AudioContent {
  type: 'audio';
  file: string;
  duration: number;
}

export type LayerContent = ImageContent | TextContent | FillContent | VideoContent | AudioContent;

/** The still picture of a layer: a file in layers/. */
export const stillFile = (content: LayerContent): string | undefined =>
  content.type === 'image' || content.type === 'text' ? content.file : undefined;

/** The video or sound of a layer: a file in media/. */
export const mediaFile = (content: LayerContent): string | undefined =>
  content.type === 'video' || content.type === 'audio' ? content.file : undefined;

/* Time ------------------------------------------------------------------------------------------------------- */

/** How a clip comes in or goes out. The slides are named by the way they move. */
export const PASSAGE_TYPES = [
  'cut', 'fade', 'slideLeft', 'slideRight', 'slideUp', 'slideDown', 'rise', 'zoom', 'pop', 'blur',
] as const;
export type PassageType = typeof PASSAGE_TYPES[number];

export interface Passage {
  type: PassageType;
  /** Seconds. */
  length: number;
}

export const EASES = ['linear', 'smooth', 'in', 'out', 'hold'] as const;
export type Ease = typeof EASES[number];

/** One point of a clip's movement, on top of its placement, so that dragging the clip moves the whole path. */
export interface MotionKey {
  /** Seconds from the start of the clip. Below 0 or past the end when the clip was cut shorter. */
  at: number;
  /** Pixels of the format, added. */
  x: number;
  y: number;
  /** Times the size. */
  scale: number;
  /** Degrees, added. */
  rotation: number;
  /** Times the layer's opacity. */
  opacity: number;
  /** The way to the next key. */
  ease: Ease;
}

/** When a layer shows. All lengths are seconds. */
export interface ClipTime {
  start: number;
  length: number;
  /** Higher tracks are in front. Pictures and sounds count theirs separately, both from 0. */
  track: number;
  /** Where in the recording the clip begins. */
  from: number;
  speed: number;
  /** 0..2, of the clip's own sound. */
  volume: number;
  /** Of the sound only. */
  fadeIn: number;
  fadeOut: number;
  /**
   * A transition is the `enter` of the next clip: the clip before it on the same track stays underneath until it is in
   * (see timeline.ts).
   */
  enter: Passage;
  leave: Passage;
  keys: MotionKey[];
}

export const newTime = (start: number, length: number, track = 0): ClipTime => ({
  start,
  length,
  track,
  from: 0,
  speed: 1,
  volume: 1,
  fadeIn: 0,
  fadeOut: 0,
  enter: { type: 'cut', length: 0 },
  leave: { type: 'cut', length: 0 },
  keys: [],
});

export const BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'softLight', 'add'] as const;
export type BlendMode = typeof BLEND_MODES[number];

export const EFFECT_TYPES = ['color', 'blur', 'outline', 'glow', 'shadow', 'vignette', 'bloom', 'grain'] as const;
export type EffectType = typeof EFFECT_TYPES[number];

/** Which numbers an effect has is in EFFECTS; `values` always holds all of them. */
export interface Effect {
  id: string;
  type: EffectType;
  on: boolean;
  values: Record<string, number>;
  /** Only effects with a colour have it. */
  color?: string;
}

/**
 * What the user set, and when. Keys: placement, crop, opacity, blend, hidden, name, order, content, effect:<effect id>, and
 * for clips time (when it shows and which part), sound (volume and fades) and motion (enter, leave and keys).
 */
export type Yours = Record<string, number>;

export interface Layer {
  id: string;
  /** Unique in the picture; the agent names layers by it. */
  name: string;
  content: LayerContent;
  placement: LayerPlacement;
  crop: LayerCrop;
  /** 0..1 */
  opacity: number;
  blend: BlendMode;
  hidden: boolean;
  /** Applied in this order. */
  effects: Effect[];
  yours: Yours;
  /** Every layer of a video has it, no layer of a picture does. */
  time?: ClipTime;
}

export interface Picture {
  /** Bottom first. In a video the tracks decide what is in front, and this order only between clips that overlap on one. */
  layers: Layer[];
  /** On the finished picture, in this order. */
  effects: Effect[];
  /** Only effect keys. */
  yours: Yours;
  /** Layers and effects the user deleted, so the agent does not quietly bring them back. */
  deleted: { name: string; at: number }[];
}

export const emptyPicture = (): Picture => ({ layers: [], effects: [], yours: {}, deleted: [] });

/* Effects ---------------------------------------------------------------------------------------------------- */

export interface EffectField {
  label: string;
  min: number;
  max: number;
  step: number;
  /** The value a new effect starts with. */
  start: number;
  /** The value that changes nothing, where a slider's double click goes. */
  neutral: number;
}

export interface EffectSpec {
  label: string;
  /** What it can be put on. */
  on: 'both' | 'layer' | 'picture';
  /** The starting colour, for effects that have one. */
  color?: string;
  fields: Record<string, EffectField>;
}

const field = (label: string, min: number, max: number, step: number, start: number, neutral = 0): EffectField =>
  ({ label, min, max, step, start, neutral });

/** Lengths are pixels of the format. */
export const EFFECTS: Record<EffectType, EffectSpec> = {
  color: {
    label: 'Colour',
    on: 'both',
    fields: {
      /** Stops. */
      exposure: field('Brightness', -2, 2, 0.01, 0),
      contrast: field('Contrast', 0.5, 2, 0.01, 1, 1),
      saturation: field('Saturation', 0, 2, 0.01, 1, 1),
      temperature: field('Warmth', -1, 1, 0.01, 0),
      hue: field('Hue', -180, 180, 1, 0),
    },
  },
  blur: { label: 'Blur', on: 'both', fields: { radius: field('Amount', 0, 100, 0.5, 6) } },
  outline: {
    label: 'Outline',
    on: 'layer',
    color: '#ffffff',
    fields: { size: field('Size', 0, 60, 1, 8), opacity: field('Strength', 0, 1, 0.01, 1) },
  },
  glow: {
    label: 'Glow',
    on: 'layer',
    color: '#ffffff',
    fields: { size: field('Size', 0, 150, 1, 30), opacity: field('Strength', 0, 1, 0.01, 0.8) },
  },
  shadow: {
    label: 'Shadow',
    on: 'layer',
    color: '#000000',
    fields: {
      x: field('Sideways', -200, 200, 1, 0),
      y: field('Down', -200, 200, 1, 12),
      blur: field('Softness', 0, 100, 1, 16),
      opacity: field('Strength', 0, 1, 0.01, 0.5),
    },
  },
  vignette: { label: 'Vignette', on: 'picture', fields: { amount: field('Amount', 0, 1, 0.01, 0.35) } },
  bloom: {
    label: 'Bloom',
    on: 'picture',
    fields: { amount: field('Amount', 0, 1, 0.01, 0.3), size: field('Size', 1, 100, 1, 24) },
  },
  grain: { label: 'Grain', on: 'picture', fields: { amount: field('Amount', 0, 1, 0.01, 0.15) } },
};

/* Changes ---------------------------------------------------------------------------------------------------- */

export interface LayerValues {
  name?: string;
  placement?: Partial<LayerPlacement>;
  crop?: Partial<LayerCrop>;
  opacity?: number;
  blend?: BlendMode;
  hidden?: boolean;
  /** `keys` replaces all of them. */
  time?: Partial<ClipTime>;
}

/** Which parts of `time` are protected together when the user sets one of them. */
export const TIME_GROUPS: Readonly<Record<'time' | 'sound' | 'motion', readonly (keyof ClipTime)[]>> = {
  time: ['start', 'length', 'track', 'from', 'speed'],
  sound: ['volume', 'fadeIn', 'fadeOut'],
  motion: ['enter', 'leave', 'keys'],
};

/** Layers are named by id. An effect without a layer is on the finished picture. */
export type PictureChange =
  | { do: 'add'; layer: Layer; index?: number }
  | { do: 'set'; layer: string; values: LayerValues }
  /**
   * New pixels, words, colour or recording. Keeps everything else. The engine has already written the file. An image keeps its middle
   * and width; text whose size changed gets the size of the new letters.
   */
  | { do: 'content'; layer: string; content: LayerContent }
  | { do: 'remove'; layer: string }
  /** A copy of a clip lies exactly on the original; duplicateClip in timeline.ts also finds it a place. */
  | { do: 'duplicate'; layer: string; id: string }
  /** `index` counts from the bottom, in the list without this layer. */
  | { do: 'order'; layer: string; index: number }
  /** Adds the effect, or replaces the one with its id. */
  | { do: 'effect'; layer?: string; effect: Effect }
  | { do: 'removeEffect'; layer?: string; effect: string }
  | { do: 'orderEffect'; layer?: string; effect: string; index: number };

export interface ChangeContext {
  by: 'user' | 'agent';
  at: number;
  /** Agent only: when the newest note it has received was written. */
  noteAt?: number;
  /** Agent only: the change is meant to replace something the user set. */
  replaceYours?: boolean;
}

export const MAX_LAYERS = 60;
export const MAX_CLIPS = 400;
export const MAX_KEYS = 200;
/** Seconds a video can last. */
export const MAX_VIDEO_LENGTH = 3600;
export const MAX_TRACK = 19;
export const MAX_EFFECTS = 12;
export const MAX_LAYER_NAME = 60;
export const MAX_TEXT = 300;
/** Far enough to push something out of view, close enough that it can be found again. */
const REACH = 20_000;
const SMALLEST = 2;
const LARGEST_CROP = 0.98;

const layerLimit = (picture: Picture, adding?: Layer): number =>
  adding?.time || picture.layers.some(layer => layer.time) ? MAX_CLIPS : MAX_LAYERS;

const COLOR = /^#[0-9a-f]{6}$/i;
const LAYER_FILE = /^layers\/[A-Za-z0-9_-]{1,80}\.png$/;
const VIDEO_FILE = /^media\/[A-Za-z0-9_-]{1,80}\.mp4$/;
const SOUND_FILE = /^media\/[A-Za-z0-9_-]{1,80}\.m4a$/;

export const isLayerFile = (file: unknown): file is string => typeof file === 'string' && LAYER_FILE.test(file);

export const isMediaFile = (file: unknown): file is string =>
  typeof file === 'string' && (VIDEO_FILE.test(file) || SOUND_FILE.test(file));

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function within(value: unknown, least: number, most: number, what: string): number {
  if (!finite(value)) throw new Error(`${what} must be a number.`);
  return Math.min(most, Math.max(least, value));
}

export function checkedColor(value: unknown, what = 'The colour'): string {
  if (typeof value !== 'string' || !COLOR.test(value)) throw new Error(`${what} must look like #ff8800.`);
  return value.toLowerCase();
}

function checkedName(value: unknown): string {
  const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_LAYER_NAME) : '';
  if (!name) throw new Error('A layer needs a name.');
  return name;
}

export function checkedPlacement(value: LayerPlacement): LayerPlacement {
  const turned = within(value.rotation, -36_000, 36_000, 'The rotation') % 360;
  return {
    x: within(value.x, -REACH, REACH, 'The position'),
    y: within(value.y, -REACH, REACH, 'The position'),
    width: within(value.width, SMALLEST, REACH, 'The width'),
    height: within(value.height, SMALLEST, REACH, 'The height'),
    // Always -180..180, so a turned layer never jumps the long way round.
    rotation: turned > 180 ? turned - 360 : turned < -180 ? turned + 360 : turned,
    flip: value.flip === true,
  };
}

export function checkedCrop(value: LayerCrop): LayerCrop {
  const left = within(value.left, 0, LARGEST_CROP, 'The crop');
  const top = within(value.top, 0, LARGEST_CROP, 'The crop');
  return {
    left,
    top,
    right: within(value.right, 0, LARGEST_CROP - left, 'The crop'),
    bottom: within(value.bottom, 0, LARGEST_CROP - top, 'The crop'),
  };
}

/** Fills in what is missing and keeps every number in range. */
export function checkedEffect(value: Partial<Effect> & { id: string }, place: 'layer' | 'picture'): Effect {
  if (!EFFECT_TYPES.includes(value.type as EffectType)) throw new Error(`There is no effect "${value.type}". Use: ${EFFECT_TYPES.join(', ')}.`);
  const type = value.type as EffectType;
  const spec = EFFECTS[type];
  if (spec.on !== 'both' && spec.on !== place) {
    throw new Error(`${spec.label} only works on ${spec.on === 'layer' ? 'a layer' : 'the whole picture'}.`);
  }
  const given = value.values ?? {};
  const unknown = Object.keys(given).find(key => !Object.hasOwn(spec.fields, key));
  if (unknown !== undefined) throw new Error(`${spec.label} has no "${unknown}". It has: ${Object.keys(spec.fields).join(', ')}.`);
  const values: Record<string, number> = {};
  for (const [key, item] of Object.entries(spec.fields)) {
    values[key] = given[key] === undefined ? item.start : within(given[key], item.min, item.max, item.label);
  }
  return {
    id: value.id,
    type,
    on: value.on !== false,
    values,
    ...(spec.color ? { color: value.color === undefined ? spec.color : checkedColor(value.color) } : {}),
  };
}

export function checkedContent(value: LayerContent): LayerContent {
  if (value.type === 'fill') {
    return {
      type: 'fill',
      color: checkedColor(value.color),
      ...(value.to === undefined ? {} : { to: checkedColor(value.to) }),
      angle: within(value.angle ?? 0, -360, 360, 'The angle'),
    };
  }
  if (value.type === 'video' || value.type === 'audio') {
    if (!(value.type === 'video' ? VIDEO_FILE : SOUND_FILE).test(value.file)) throw new Error('The recording of a clip is missing.');
    const duration = within(value.duration, 0, 86_400, 'The length of the recording');
    if (value.type === 'audio') return { type: 'audio', file: value.file, duration };
    return {
      type: 'video',
      file: value.file,
      width: within(value.width, 1, REACH, 'The width'),
      height: within(value.height, 1, REACH, 'The height'),
      duration,
      sound: value.sound === true,
    };
  }
  if (!isLayerFile(value.file)) throw new Error('The picture of a layer is missing.');
  const file = {
    file: value.file,
    width: within(value.width, 1, REACH, 'The width'),
    height: within(value.height, 1, REACH, 'The height'),
  };
  if (value.type === 'image') return { type: 'image', ...file };
  if (value.type !== 'text') throw new Error('A layer is a picture, text or a colour.');
  const words = typeof value.text === 'string' ? value.text.slice(0, MAX_TEXT) : '';
  if (!words.trim()) throw new Error('Write the text first.');
  return {
    type: 'text',
    text: words,
    font: typeof value.font === 'string' && value.font.trim() ? value.font.trim().slice(0, 80) : 'Arial',
    bold: value.bold !== false,
    size: within(value.size, 4, 2000, 'The text size'),
    color: checkedColor(value.color),
    ...file,
  };
}

function checkedPassage(value: Partial<Passage> | undefined, what: string): Passage {
  const type = value?.type ?? 'cut';
  if (!PASSAGE_TYPES.includes(type)) throw new Error(`There is no transition "${String(type)}". Use: ${PASSAGE_TYPES.join(', ')}.`);
  return type === 'cut' ? { type, length: 0 } : { type, length: within(value?.length ?? 0.4, 0.05, 10, what) };
}

function checkedKey(value: Partial<MotionKey>): MotionKey {
  const ease = value.ease ?? 'smooth';
  if (!EASES.includes(ease)) throw new Error(`There is no ease "${String(ease)}". Use: ${EASES.join(', ')}.`);
  return {
    at: within(value.at, -MAX_VIDEO_LENGTH, MAX_VIDEO_LENGTH, 'The time of a key'),
    x: within(value.x ?? 0, -REACH, REACH, 'The movement'),
    y: within(value.y ?? 0, -REACH, REACH, 'The movement'),
    scale: within(value.scale ?? 1, 0, 50, 'The scale'),
    rotation: within(value.rotation ?? 0, -36_000, 36_000, 'The rotation'),
    opacity: within(value.opacity ?? 1, 0, 1, 'The opacity'),
    ease,
  };
}

/** Fills in what is missing and keeps every number in range. */
export function checkedTime(value: Partial<ClipTime>): ClipTime {
  const length = within(value.length, 0.01, MAX_VIDEO_LENGTH, 'The length');
  if (value.keys !== undefined && !Array.isArray(value.keys)) throw new Error('The movement must be a list.');
  return {
    start: within(value.start, 0, MAX_VIDEO_LENGTH, 'The start'),
    length,
    track: Math.round(within(value.track ?? 0, 0, MAX_TRACK, 'The track')),
    from: within(value.from ?? 0, 0, 86_400, 'The start in the recording'),
    speed: within(value.speed ?? 1, 0.1, 10, 'The speed'),
    volume: within(value.volume ?? 1, 0, 2, 'The volume'),
    fadeIn: within(value.fadeIn ?? 0, 0, length, 'The fade'),
    fadeOut: within(value.fadeOut ?? 0, 0, length, 'The fade'),
    enter: checkedPassage(value.enter, 'The transition'),
    leave: checkedPassage(value.leave, 'The transition'),
    keys: (value.keys ?? []).slice(0, MAX_KEYS).map(checkedKey).sort((first, second) => first.at - second.at),
  };
}

function checkedLayer(value: Layer): Layer {
  if (typeof value.id !== 'string' || !value.id) throw new Error('A layer needs an id.');
  return {
    id: value.id,
    name: checkedName(value.name),
    content: checkedContent(value.content),
    placement: checkedPlacement(value.placement),
    crop: checkedCrop(value.crop),
    opacity: within(value.opacity, 0, 1, 'The opacity'),
    blend: checkedBlend(value.blend),
    hidden: value.hidden === true,
    effects: value.effects.slice(0, MAX_EFFECTS).map(effect => checkedEffect(effect, 'layer')),
    yours: { ...value.yours },
    ...(value.time ? { time: checkedTime(value.time) } : {}),
  };
}

function checkedBlend(value: unknown): BlendMode {
  if (!BLEND_MODES.includes(value as BlendMode)) throw new Error(`There is no blend "${String(value)}". Use: ${BLEND_MODES.join(', ')}.`);
  return value as BlendMode;
}

/** A new layer with everything at rest. */
export const newLayer = (id: string, name: string, content: LayerContent, placement: LayerPlacement): Layer => ({
  id, name, content, placement, crop: { left: 0, top: 0, right: 0, bottom: 0 }, opacity: 1, blend: 'normal', hidden: false, effects: [], yours: {},
});

/** `name`, or `name 2`, `name 3`... when it is taken. */
export function freeName(picture: Picture, name: string, except?: string): string {
  const taken = new Set(picture.layers.filter(layer => layer.id !== except).map(layer => layer.name.toLowerCase()));
  const clean = checkedName(name);
  for (let n = 1; ; n++) {
    const ending = n === 1 ? '' : ` ${n}`;
    const candidate = clean.slice(0, MAX_LAYER_NAME - ending.length) + ending;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

const same = (first: string, second: string): boolean => first.toLowerCase() === second.toLowerCase();

const effectName = (type: EffectType, layer?: Layer): string => `${EFFECTS[type].label} on ${layer ? layer.name : 'the whole picture'}`;

export function applyChanges(before: Picture, changes: readonly PictureChange[], context: ChangeContext): Picture {
  const picture = structuredClone(before);
  const { by, at } = context;

  /** Refuses the agent when the user set this; notes it when the user is setting it now. */
  const claim = (yours: Yours, key: string, what: string): void => {
    if (by === 'user') yours[key] = at;
    else if (yours[key] !== undefined) {
      allowReplacing(yours[key], `The user set ${what} by hand`);
      delete yours[key];
    }
  };
  const allowReplacing = (when: number, reason: string): void => {
    if (context.replaceYours && context.noteAt !== undefined && context.noteAt > when) return;
    throw new Error(`${reason}, so it stays as it is. Only change it when a later note from the user asks for that, with replace_user_edits.`);
  };
  const assertNotDeleted = (name: string): void => {
    const gone = picture.deleted.find(item => same(item.name, name));
    if (!gone || by === 'user') return;
    allowReplacing(gone.at, `The user deleted "${name}"`);
    picture.deleted = picture.deleted.filter(item => item !== gone);
  };
  const noteDeleted = (name: string): void => {
    if (by !== 'user') return;
    picture.deleted = [...picture.deleted.filter(item => !same(item.name, name)), { name, at }].slice(-100);
  };
  const assertRoom = (adding: Layer): void => {
    const most = layerLimit(picture, adding);
    if (picture.layers.length >= most) throw new Error(`There can be at most ${most} ${adding.time ? 'clips' : 'layers'}.`);
  };
  const find = (id: string): Layer => {
    const layer = picture.layers.find(item => item.id === id);
    if (!layer) throw new Error('That layer is no longer there.');
    return layer;
  };
  /** Where an effect lives: on a layer or on the picture. */
  const holder = (id: string | undefined): { effects: Effect[]; yours: Yours; layer?: Layer } => {
    if (id === undefined) return picture;
    const layer = find(id);
    return { effects: layer.effects, yours: layer.yours, layer };
  };
  const insert = <T>(list: T[], item: T, index: number | undefined): void => {
    const place = finite(index) ? Math.min(list.length, Math.max(0, Math.round(index))) : list.length;
    list.splice(place, 0, item);
  };

  const applyOne = (change: PictureChange): void => {
    switch (change.do) {
      case 'add': {
        const layer = checkedLayer(change.layer);
        assertRoom(layer);
        assertNotDeleted(layer.name);
        if (picture.layers.some(item => item.id === layer.id)) throw new Error('That layer is already there.');
        layer.name = freeName(picture, layer.name);
        insert(picture.layers, layer, change.index);
        return;
      }
      case 'set': {
        const layer = find(change.layer);
        const { name, placement, crop, opacity, blend, hidden, time } = change.values;
        if (name !== undefined && checkedName(name) !== layer.name) {
          claim(layer.yours, 'name', `the name of "${layer.name}"`);
          layer.name = freeName(picture, name, layer.id);
        }
        if (placement) {
          claim(layer.yours, 'placement', `where "${layer.name}" is`);
          layer.placement = checkedPlacement({ ...layer.placement, ...placement });
        }
        if (crop) {
          claim(layer.yours, 'crop', `the crop of "${layer.name}"`);
          layer.crop = checkedCrop({ ...layer.crop, ...crop });
        }
        if (opacity !== undefined) {
          claim(layer.yours, 'opacity', `the opacity of "${layer.name}"`);
          layer.opacity = within(opacity, 0, 1, 'The opacity');
        }
        if (blend !== undefined) {
          claim(layer.yours, 'blend', `the blending of "${layer.name}"`);
          layer.blend = checkedBlend(blend);
        }
        if (hidden !== undefined) {
          claim(layer.yours, 'hidden', `whether "${layer.name}" shows`);
          layer.hidden = hidden === true;
        }
        if (time) {
          if (!layer.time) throw new Error('Only the clips of a video have a time.');
          const given = Object.keys(time).filter(key => time[key as keyof ClipTime] !== undefined);
          const sets = (group: keyof typeof TIME_GROUPS): boolean => TIME_GROUPS[group].some(key => given.includes(key));
          if (sets('time')) claim(layer.yours, 'time', `when "${layer.name}" shows`);
          if (sets('sound')) claim(layer.yours, 'sound', `the sound of "${layer.name}"`);
          if (sets('motion')) claim(layer.yours, 'motion', `how "${layer.name}" moves`);
          layer.time = checkedTime({ ...layer.time, ...Object.fromEntries(given.map(key => [key, time[key as keyof ClipTime]])) });
        }
        return;
      }
      case 'content': {
        const layer = find(change.layer);
        const old = layer.content;
        const content = checkedContent(change.content);
        if ((old.type === 'audio') !== (content.type === 'audio')) throw new Error('A sound and a picture cannot take each other\'s place.');
        // A new take of a picture is what the agent is for; words and colours the user typed are not.
        if (by === 'user' || old.type === 'text' || old.type === 'fill') claim(layer.yours, 'content', `what "${layer.name}" says or its colour`);
        layer.content = content;
        if (content.type === 'fill' || content.type === 'audio') return;
        if (content.type === 'text' && old.type === 'text') {
          // The letters keep the scale they are shown at.
          const scale = layer.placement.width / (old.width * (1 - layer.crop.left - layer.crop.right));
          layer.placement.width = content.width * scale;
          layer.placement.height = content.height * scale;
          layer.crop = { left: 0, top: 0, right: 0, bottom: 0 };
        } else {
          const shownWidth = content.width * (1 - layer.crop.left - layer.crop.right);
          const shownHeight = content.height * (1 - layer.crop.top - layer.crop.bottom);
          layer.placement.height = layer.placement.width * shownHeight / shownWidth;
        }
        layer.placement = checkedPlacement(layer.placement);
        return;
      }
      case 'remove': {
        const layer = find(change.layer);
        // Deleting a layer would throw the user's work on it away.
        if (by === 'agent' && Object.keys(layer.yours).length) {
          allowReplacing(Math.max(...Object.values(layer.yours)), `The user changed "${layer.name}" by hand`);
        }
        picture.layers = picture.layers.filter(item => item !== layer);
        noteDeleted(layer.name);
        return;
      }
      case 'duplicate': {
        const layer = find(change.layer);
        assertRoom(layer);
        if (!change.id || picture.layers.some(item => item.id === change.id)) throw new Error('A copy needs a new id.');
        const copy = structuredClone(layer);
        copy.id = change.id;
        copy.name = freeName(picture, layer.name);
        if (!copy.time) {
          copy.placement.x += 24;
          copy.placement.y += 24;
        }
        picture.layers.splice(picture.layers.indexOf(layer) + 1, 0, copy);
        return;
      }
      case 'order': {
        const layer = find(change.layer);
        claim(layer.yours, 'order', `the place of "${layer.name}" in the list`);
        picture.layers = picture.layers.filter(item => item !== layer);
        insert(picture.layers, layer, change.index);
        return;
      }
      case 'effect': {
        const { effects, yours, layer } = holder(change.layer);
        const effect = checkedEffect(change.effect, layer ? 'layer' : 'picture');
        if (!effect.id) throw new Error('An effect needs an id.');
        const index = effects.findIndex(item => item.id === effect.id);
        const name = effectName(effect.type, layer);
        if (index < 0) {
          if (effects.length >= MAX_EFFECTS) throw new Error(`At most ${MAX_EFFECTS} effects fit here.`);
          assertNotDeleted(name);
        } else if (effects[index].type !== effect.type) throw new Error('An effect cannot turn into another one. Remove it and add the new one.');
        claim(yours, `effect:${effect.id}`, name);
        if (index < 0) effects.push(effect);
        else effects[index] = effect;
        return;
      }
      case 'removeEffect':
      case 'orderEffect': {
        const { effects, yours, layer } = holder(change.layer);
        const index = effects.findIndex(item => item.id === change.effect);
        if (index < 0) throw new Error('That effect is no longer there.');
        const name = effectName(effects[index].type, layer);
        claim(yours, `effect:${change.effect}`, name);
        const [effect] = effects.splice(index, 1);
        if (change.do === 'orderEffect') insert(effects, effect, change.index);
        else {
          delete yours[`effect:${change.effect}`];
          noteDeleted(name);
        }
        return;
      }
    }
  };
  for (const change of changes) applyOne(change);
  return picture;
}

/** Reads a saved picture that may be old or edited by hand. What cannot be read is left out. */
export function readPicture(value: unknown): Picture | undefined {
  const raw = value as Partial<Picture> | undefined;
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.layers)) return undefined;
  const picture = emptyPicture();
  const keep = <T>(list: unknown, read: (item: T) => void): void => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      try { read(item as T); }
      catch { /* left out */ }
    }
  };
  const times = (yours: unknown): Yours =>
    Object.fromEntries(Object.entries(yours && typeof yours === 'object' ? yours : {}).filter(([, when]) => finite(when))) as Yours;
  keep<Layer>(raw.layers, item => {
    const layer = checkedLayer({ ...item, effects: [], yours: times(item.yours) });
    keep<Effect>(item.effects, effect => layer.effects.push(checkedEffect(effect, 'layer')));
    if (picture.layers.length < layerLimit(picture, layer) && !picture.layers.some(other => other.id === layer.id)) picture.layers.push(layer);
  });
  keep<Effect>(raw.effects, effect => picture.effects.push(checkedEffect(effect, 'picture')));
  picture.yours = times(raw.yours);
  keep<{ name: string; at: number }>(raw.deleted, item => {
    if (typeof item.name === 'string' && finite(item.at)) picture.deleted.push({ name: item.name, at: item.at });
  });
  return picture;
}
