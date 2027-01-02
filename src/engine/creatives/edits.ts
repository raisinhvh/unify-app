/**
 * The work on layered pictures that needs no disk, Blender or screen: undo history, the agent's edits as PictureChange
 * lists, a picture as text, what the user changed and which layers a marked area covers.
 */
import { randomUUID } from 'node:crypto';
import {
  applyChanges, EFFECTS, mediaFile, stillFile, TIME_GROUPS,
  type BlendMode, type ChangeContext, type Effect, type EffectType, type ImageContent, type Layer, type LayerContent,
  type LayerCrop, type LayerPlacement, type LayerValues, type Picture, type PictureChange, type TextContent,
} from './picture';
import { closeGap, duplicateClip, isSound, splitClip, toFrame, type Clip } from './timeline';
import type { CreativeFormat, FrameArea, TextValues } from './types';
import { describeTime, fittedTime, placedTime, seconds, timeValues, type TimeEdit } from './videoEdits';

const MAX_HISTORY = 100;
const MERGE_MS = 1000;
const MAX_TOLD = 20;

/* History ---------------------------------------------------------------------------------------------------- */

/** Whole pictures, so undo covers the user's and the agent's changes alike. Only kept while Unify runs. */
export class PictureHistory {
  private past: Picture[] = [];
  private future: Picture[] = [];
  private last?: { key: string; at: number };

  public get canUndo(): boolean {
    return this.past.length > 0;
  }

  public get canRedo(): boolean {
    return this.future.length > 0;
  }

  /** `key` names what a small edit changes; the same one again soon after joins the entry. */
  public record(before: Picture, at: number, key?: string): void {
    const joins = key !== undefined && this.last?.key === key && at - this.last.at < MERGE_MS && this.past.length > 0;
    if (!joins) {
      this.past.push(before);
      if (this.past.length > MAX_HISTORY) this.past.shift();
    }
    this.future = [];
    this.last = key === undefined ? undefined : { key, at };
  }

  public undo(current: Picture): Picture | undefined {
    const previous = this.past.pop();
    if (previous) this.future.push(current);
    this.last = undefined;
    return previous;
  }

  public redo(current: Picture): Picture | undefined {
    const next = this.future.pop();
    if (next) this.past.push(current);
    this.last = undefined;
    return next;
  }
}

/** Undefined for edits that never join others. */
export function mergeKey(changes: readonly PictureChange[]): string | undefined {
  if (changes.length !== 1) return undefined;
  const [change] = changes;
  if (change.do === 'effect') return `effect:${change.layer ?? ''}:${change.effect.id}`;
  if (change.do !== 'set') return undefined;
  const fields = Object.keys(change.values);
  return fields.length === 1 ? `set:${change.layer}:${fields[0]}` : undefined;
}

/* The agent's edits ------------------------------------------------------------------------------------------ */

export interface EffectEdit {
  type: EffectType;
  on?: boolean;
  color?: string;
  values: Record<string, number>;
}

export interface FillEdit {
  color: string;
  to?: string;
  angle?: number;
}

export interface LayerEdit {
  file?: string;
  text?: TextValues;
  fill?: FillEdit;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  flip?: boolean;
  crop?: Partial<LayerCrop>;
  opacity?: number;
  blend?: BlendMode;
  hidden?: boolean;
  effects?: EffectEdit[];
  above?: string;
  below?: string;
  /** Videos only. */
  time?: TimeEdit;
}

export type AgentEdit =
  | (LayerEdit & { do: 'add'; name: string })
  | (LayerEdit & { do: 'change'; layer: string; rename?: string })
  | { do: 'remove'; layer: string }
  | { do: 'duplicate'; layer: string; name?: string }
  | { do: 'split'; layer: string; at: number; name?: string }
  | { do: 'close_gap'; at: number; track: number; sound: boolean }
  | (EffectEdit & { do: 'effect'; layer?: string })
  | { do: 'remove_effect'; layer?: string; type: EffectType };

/** Makes the files an edit needs. */
export interface EditFiles {
  image(source: string): Promise<ImageContent>;
  text(values: TextValues): Promise<TextContent>;
  /** Videos only: a picture, a recording or a sound. */
  media?(source: string): Promise<LayerContent>;
}

export function layerNamed(picture: Picture, name: string): Layer {
  const layer = picture.layers.find(item => item.name.toLowerCase() === name.trim().toLowerCase());
  if (layer) return layer;
  const names = picture.layers.map(item => `"${item.name}"`).reverse().join(', ');
  throw new Error(names ? `There is no layer "${name}". Layers: ${names}.` : `There is no layer "${name}". The picture has no layer yet.`);
}

function nameTaken(picture: Picture, name: string, except?: string): boolean {
  return picture.layers.some(layer => layer.id !== except && layer.name.toLowerCase() === name.trim().toLowerCase());
}

const visible = (crop: LayerCrop): { width: number; height: number } =>
  ({ width: 1 - crop.left - crop.right, height: 1 - crop.top - crop.bottom });

/** One given side keeps the shape. */
function sized(width: number | undefined, height: number | undefined, shape: { width: number; height: number }): { width: number; height: number } | undefined {
  if (width !== undefined && height !== undefined) return { width, height };
  if (width !== undefined) return { width, height: width * shape.height / shape.width };
  if (height !== undefined) return { width: height * shape.width / shape.height, height };
  return undefined;
}

function startSize(edit: LayerEdit, content: LayerContent, format: CreativeFormat): { width: number; height: number } {
  const frame = { width: format.width, height: format.height };
  if (content.type === 'fill' || content.type === 'audio') return { width: edit.width ?? frame.width, height: edit.height ?? frame.height };
  const part = visible({ left: 0, top: 0, right: 0, bottom: 0, ...edit.crop });
  const shape = { width: content.width * Math.max(part.width, 0.02), height: content.height * Math.max(part.height, 0.02) };
  const given = sized(edit.width, edit.height, shape);
  if (given) return given;
  if (content.type === 'text') return shape;
  if (Math.abs(shape.width / shape.height / (frame.width / frame.height) - 1) <= 0.02) return frame;
  const scale = Math.min(frame.width / shape.width, frame.height / shape.height);
  return { width: shape.width * scale, height: shape.height * scale };
}

/** A white outline around words is invisible on the white letters most text starts with. */
const startColor = (type: EffectType, content?: LayerContent): string | undefined =>
  type === 'outline' && content?.type === 'text' ? '#101014' : undefined;

const newEffect = (edit: EffectEdit, content?: LayerContent): Effect => {
  const color = edit.color ?? startColor(edit.type, content);
  return {
    id: randomUUID(),
    type: edit.type,
    on: edit.on !== false,
    values: edit.values,
    ...(color === undefined ? {} : { color }),
  };
};

/** Where a layer goes in a list that does not hold it, or undefined when the edit does not say. */
function indexFor(picture: Picture, edit: LayerEdit, except?: string): number | undefined {
  const name = edit.above ?? edit.below;
  if (name === undefined) return undefined;
  const other = layerNamed(picture, name);
  if (other.id === except) throw new Error('A layer cannot be placed against itself.');
  const index = picture.layers.filter(layer => layer.id !== except).indexOf(other);
  return edit.above === undefined ? index : index + 1;
}

async function newContent(edit: LayerEdit, files: EditFiles): Promise<LayerContent> {
  if (edit.file !== undefined) return (files.media ?? files.image)(edit.file);
  if (edit.text !== undefined) return files.text(edit.text);
  const fill = edit.fill!;
  return { type: 'fill', color: fill.color, ...(fill.to === undefined ? {} : { to: fill.to }), angle: fill.angle ?? 0 };
}

async function replacement(layer: Layer, edit: LayerEdit, files: EditFiles): Promise<LayerContent | undefined> {
  const old = layer.content;
  if (edit.file !== undefined) {
    const takes = old.type === 'image' || Boolean(files.media && mediaFile(old));
    if (!takes) throw new Error(`"${layer.name}" is not a picture layer, so it cannot take a file. Add a new layer instead.`);
    return (files.media ?? files.image)(edit.file);
  }
  if (edit.text !== undefined) {
    if (old.type !== 'text') throw new Error(`"${layer.name}" is not a text layer.`);
    const { text, font, bold, size, color } = old;
    return files.text({ text, font, bold, size, color, ...edit.text });
  }
  if (edit.fill !== undefined) {
    if (old.type !== 'fill') throw new Error(`"${layer.name}" is not a colour layer.`);
    return newContent(edit, files);
  }
  return undefined;
}

/**
 * Applies the agent's edits one after the other, all or nothing. Returns the picture, the changes that were made and the
 * ids of the layers they touched.
 */
export async function agentChanges(
  before: Picture,
  edits: readonly AgentEdit[],
  format: CreativeFormat,
  context: ChangeContext,
  files: EditFiles,
  /** Only for videos. */
  fps?: number,
): Promise<{ picture: Picture; changes: PictureChange[]; touched: string[] }> {
  let picture = before;
  const changes: PictureChange[] = [];
  const touched = new Set<string>();
  const apply = (...batch: PictureChange[]): void => {
    picture = applyChanges(picture, batch, context);
    changes.push(...batch);
  };

  const add = async (edit: Extract<AgentEdit, { do: 'add' }>): Promise<void> => {
    if (nameTaken(picture, edit.name)) throw new Error(`There is already a layer "${edit.name}". Use change, or another name.`);
    const content = await newContent(edit, files);
    const id = randomUUID();
    const index = indexFor(picture, edit);
    const placement: LayerPlacement = {
      x: edit.x ?? format.width / 2,
      y: edit.y ?? format.height / 2,
      ...startSize(edit, content, format),
      rotation: edit.rotation ?? 0,
      flip: edit.flip ?? false,
    };
    const layer: Layer = {
      id,
      name: edit.name,
      content,
      placement,
      ...(fps === undefined ? {} : { time: placedTime(picture, content, placement, format, edit.time ?? {}, fps) }),
      crop: { left: 0, top: 0, right: 0, bottom: 0, ...edit.crop },
      opacity: edit.opacity ?? 1,
      blend: edit.blend ?? 'normal',
      hidden: edit.hidden ?? false,
      effects: (edit.effects ?? []).map(item => newEffect(item, content)),
      yours: {},
    };
    apply({ do: 'add', layer, ...(index === undefined ? {} : { index }) });
    touched.add(id);
  };

  const effect = (edit: EffectEdit, layer: string | undefined): void => {
    const holder = layer === undefined ? picture : layerNamed(picture, layer);
    const id = layer === undefined ? undefined : (holder as Layer).id;
    const old = holder.effects.find(item => item.type === edit.type);
    const color = edit.color ?? old?.color;
    const next: Effect = old
      ? {
        ...old,
        on: edit.on ?? old.on,
        values: { ...old.values, ...edit.values },
        ...(color === undefined ? {} : { color }),
      }
      : newEffect(edit, layer === undefined ? undefined : (holder as Layer).content);
    if (edit.color !== undefined && !EFFECTS[edit.type].color) throw new Error(`${EFFECTS[edit.type].label} has no colour.`);
    apply({ do: 'effect', ...(id ? { layer: id } : {}), effect: next });
    if (id) touched.add(id);
  };

  const change = async (edit: Extract<AgentEdit, { do: 'change' }>): Promise<void> => {
    const layer = layerNamed(picture, edit.layer);
    const id = layer.id;
    const current = (): Layer => picture.layers.find(item => item.id === id)!;
    touched.add(id);
    const content = await replacement(layer, edit, files);
    if (content) apply({ do: 'content', layer: id, content });
    const given = edit.time ? timeValues(edit.time) : undefined;
    // A shorter recording pulls the clip inside it, unless the user set its time.
    const fitted = content && fps !== undefined && layer.time && layer.yours.time === undefined ? fittedTime(layer.time, content, fps) : {};
    const time = { ...fitted, ...given };

    const now = current();
    const values: LayerValues = {};
    const placement: Partial<LayerPlacement> = {};
    for (const key of ['x', 'y', 'rotation'] as const) if (edit[key] !== undefined) placement[key] = edit[key];
    if (edit.flip !== undefined) placement.flip = edit.flip;
    let size = sized(edit.width, edit.height, now.placement);
    if (edit.crop) {
      values.crop = edit.crop;
      const old = visible(now.crop);
      const cut = visible({ ...now.crop, ...edit.crop });
      // The pixels keep their scale, so what is left is not stretched.
      const kept = {
        width: now.placement.width * Math.max(cut.width, 0.02) / old.width,
        height: now.placement.height * Math.max(cut.height, 0.02) / old.height,
      };
      size = sized(edit.width, edit.height, kept) ?? kept;
    }
    // New letter heights are meant as they are shown, unless the user sized the layer.
    if (!size && content?.type === 'text' && edit.text?.size !== undefined && now.yours.placement === undefined) {
      size = { width: content.width, height: content.height };
    }
    Object.assign(placement, size);
    if (Object.keys(placement).length) values.placement = placement;
    if (edit.opacity !== undefined) values.opacity = edit.opacity;
    if (edit.blend !== undefined) values.blend = edit.blend;
    if (edit.hidden !== undefined) values.hidden = edit.hidden;
    if (Object.keys(time).length) values.time = time;
    if (edit.rename !== undefined) {
      if (nameTaken(picture, edit.rename, id)) throw new Error(`There is already a layer "${edit.rename}".`);
      values.name = edit.rename;
    }
    if (Object.keys(values).length) apply({ do: 'set', layer: id, values });
    const index = indexFor(picture, edit, id);
    if (index !== undefined) apply({ do: 'order', layer: id, index });
    for (const item of edit.effects ?? []) effect(item, current().name);
  };

  const run = async (edit: AgentEdit): Promise<void> => {
    if (fps === undefined && (edit.do === 'split' || edit.do === 'close_gap' || ('time' in edit && edit.time))) {
      throw new Error('Only the clips of a video have a time.');
    }
    switch (edit.do) {
      case 'add': return add(edit);
      case 'change': return change(edit);
      case 'remove': {
        apply({ do: 'remove', layer: layerNamed(picture, edit.layer).id });
        return;
      }
      case 'duplicate': {
        const layer = layerNamed(picture, edit.layer);
        if (edit.name !== undefined && nameTaken(picture, edit.name)) throw new Error(`There is already a layer "${edit.name}".`);
        // An add, not a duplicate change: the copy is the agent's, so nothing on it counts as set by hand.
        const copy = structuredClone(layer);
        copy.id = randomUUID();
        copy.name = edit.name ?? layer.name;
        if (copy.time && fps !== undefined) {
          const placed = duplicateClip(picture, layer as Clip, fps, copy.id)[1] as Extract<PictureChange, { do: 'set' }>;
          Object.assign(copy.time, placed.values.time);
        } else {
          copy.placement.x += 24;
          copy.placement.y += 24;
        }
        copy.yours = {};
        copy.effects = copy.effects.map(item => ({ ...item, id: randomUUID() }));
        apply({ do: 'add', layer: copy, index: picture.layers.indexOf(layer) + 1 });
        touched.add(copy.id);
        return;
      }
      case 'split': {
        const layer = layerNamed(picture, edit.layer);
        const id = randomUUID();
        const parts = layer.time && fps !== undefined ? splitClip(layer as Clip, toFrame(edit.at, fps), fps, id) : [];
        if (!parts.length) throw new Error(`"${layer.name}" cannot be split at ${seconds(edit.at)} s, because it does not show then.`);
        if (edit.name !== undefined && nameTaken(picture, edit.name)) throw new Error(`There is already a layer "${edit.name}".`);
        apply(...parts);
        if (edit.name !== undefined) apply({ do: 'set', layer: id, values: { name: edit.name } });
        touched.add(layer.id);
        touched.add(id);
        return;
      }
      case 'close_gap': {
        const moved = fps === undefined ? [] : closeGap(picture, edit.sound, edit.track, toFrame(edit.at, fps), fps);
        if (!moved.length) throw new Error(`There is no gap on that track at ${seconds(edit.at)} s.`);
        apply(...moved);
        for (const change of moved) if (change.do === 'set') touched.add(change.layer);
        return;
      }
      case 'effect': return effect(edit, edit.layer);
      case 'remove_effect': {
        const layer = edit.layer === undefined ? undefined : layerNamed(picture, edit.layer);
        const found = (layer ?? picture).effects.find(item => item.type === edit.type);
        if (!found) throw new Error(`There is no ${edit.type} effect on ${layer ? `"${layer.name}"` : 'the whole picture'}.`);
        apply({ do: 'removeEffect', ...(layer ? { layer: layer.id } : {}), effect: found.id });
        if (layer) touched.add(layer.id);
        return;
      }
    }
  };

  for (const [index, edit] of edits.entries()) {
    try { await run(edit); }
    catch (error) {
      if (edits.length === 1 || (error as NodeJS.ErrnoException).syscall) throw error;
      throw new Error(`Edit ${index + 1}: ${(error as Error).message}`);
    }
  }
  return { picture, changes, touched: [...touched] };
}

/* A picture as text ------------------------------------------------------------------------------------------ */

const round = (value: number): number => Math.round(value * 100) / 100;

const YOURS: Record<string, string> = {
  placement: 'position and size',
  crop: 'crop',
  opacity: 'opacity',
  blend: 'blending',
  hidden: 'visibility',
  name: 'name',
  order: 'place in the list',
  content: 'words or colour',
  time: 'when it shows',
  sound: 'its sound',
  motion: 'how it moves',
};

function describeEffects(effects: readonly Effect[]): string {
  return effects.map(effect => {
    const values = Object.entries(effect.values).map(([key, value]) => `${key} ${round(value)}`);
    if (effect.color) values.push(`color ${effect.color}`);
    return `${effect.type}${effect.on ? '' : ' (off)'} (${values.join(', ')})`;
  }).join('; ');
}

function byHand(yours: Record<string, number>, effects: readonly Effect[]): string[] {
  return Object.keys(yours).map(key => {
    if (!key.startsWith('effect:')) return YOURS[key] ?? key;
    return `${effects.find(effect => `effect:${effect.id}` === key)?.type ?? 'a removed'} effect`;
  });
}

function describeContent(content: LayerContent): string {
  switch (content.type) {
    case 'image': return `picture, file ${content.width} x ${content.height}`;
    case 'video': return `recording, ${content.width} x ${content.height}, ${round(content.duration)} s long${content.sound ? ', with sound' : ''}`;
    case 'audio': return `sound, ${round(content.duration)} s long`;
    case 'text': return `text ${JSON.stringify(content.text)}, font ${content.font}${content.bold ? ' bold' : ''}, size ${round(content.size)}, color ${content.color}`;
    case 'fill': return `colour ${content.color}${content.to ? ` to ${content.to} at angle ${round(content.angle)}` : ''}`;
  }
}

function describeLook(layer: Layer): string[] {
  const { placement, crop } = layer;
  return [
    `x ${round(placement.x)}, y ${round(placement.y)}, width ${round(placement.width)}, height ${round(placement.height)}`,
    ...(placement.rotation ? [`rotation ${round(placement.rotation)}`] : []),
    ...(placement.flip ? ['flipped'] : []),
    ...(crop.left || crop.top || crop.right || crop.bottom
      ? [`crop left ${round(crop.left)}, top ${round(crop.top)}, right ${round(crop.right)}, bottom ${round(crop.bottom)}`]
      : []),
    ...(layer.opacity < 1 ? [`opacity ${round(layer.opacity)}`] : []),
    ...(layer.blend === 'normal' ? [] : [`blend ${layer.blend}`]),
  ];
}

export function describeLayer(layer: Layer): string {
  const { content, time } = layer;
  const parts = [
    describeContent(content),
    ...(time ? describeTime(time, content) : []),
    ...(content.type === 'audio' ? [] : describeLook(layer)),
    ...(layer.hidden ? ['hidden'] : []),
    ...(layer.effects.length ? [`effects: ${describeEffects(layer.effects)}`] : []),
  ];
  const hand = byHand(layer.yours, layer.effects);
  return `"${layer.name}": ${parts.join(', ')}${hand.length ? `. Set by the user: ${hand.join(', ')}` : ''}`;
}

const pictureNotes = (picture: Picture): string[] => {
  const hand = byHand(picture.yours, picture.effects);
  return [
    ...(picture.effects.length ? [`On the whole picture: ${describeEffects(picture.effects)}${hand.length ? `. Set by the user: ${hand.join(', ')}` : ''}`] : []),
    ...(picture.deleted.length ? [`The user deleted: ${picture.deleted.map(item => item.name).join(', ')}. Do not bring these back.`] : []),
  ];
};

/** A video as text, track by track, the front one first, then the sounds. */
export function describeVideo(picture: Picture, format: CreativeFormat): string[] {
  const clips = picture.layers.filter((layer): layer is Clip => layer.time !== undefined);
  const rows = (sound: boolean): string[] => {
    const own = clips.filter(clip => isSound(clip.content) === sound);
    return [...new Set(own.map(clip => clip.time.track))].sort((first, second) => second - first).flatMap(track => [
      `${sound ? 'Sound track' : 'Track'} ${track}:`,
      ...own.filter(clip => clip.time.track === track)
        .sort((first, second) => first.time.start - second.time.start)
        .map(clip => `- ${describeLayer(clip)}`),
    ]);
  };
  return [
    clips.length
      ? `Clips of the ${format.width} x ${format.height} video, front tracks first (x, y are the middle):`
      : 'The video has no clip yet.',
    ...rows(false),
    ...rows(true),
    ...pictureNotes(picture),
  ];
}

export function describePicture(picture: Picture, format: CreativeFormat): string[] {
  return [
    picture.layers.length ? `Layers of the ${format.width} x ${format.height} picture, top first (x, y are the middle):` : 'The picture has no layer yet.',
    ...[...picture.layers].reverse().map(layer => `- ${describeLayer(layer)}`),
    ...pictureNotes(picture),
  ];
}

/** Layers whose files are shown clearly larger than they are. */
export function softLayers(picture: Picture, ids?: readonly string[]): string[] {
  return picture.layers.flatMap(layer => {
    const { type } = layer.content;
    if ((type !== 'image' && type !== 'video') || (ids && !ids.includes(layer.id))) return [];
    const { width, height } = layer.content as { width: number; height: number };
    const scale = layer.placement.width / (width * visible(layer.crop).width);
    return scale > 1.3 ? [`"${layer.name}" is shown ${round(scale)} times larger than its file (${width} x ${height}), so it looks soft.`] : [];
  });
}

/* What the user changed -------------------------------------------------------------------------------------- */

const short = (value: string): string => value.length > 60 ? `${value.slice(0, 57)}...` : value;

function effectChanges(told: Map<string, string>, holder: string, on: string, before: readonly Effect[], after: readonly Effect[]): void {
  for (const effect of after) {
    const old = before.find(item => item.id === effect.id);
    const label = EFFECTS[effect.type].label;
    const key = `effect:${holder}:${effect.id}`;
    if (!old) {
      told.set(key, `added ${label} to ${on}`);
      continue;
    }
    if (old.on !== effect.on) told.set(`${key}:on`, `turned ${label} on ${on} ${effect.on ? 'on' : 'off'}`);
    if (old.color !== effect.color) told.set(`${key}:color`, `changed the colour of ${label} on ${on} to ${effect.color}`);
    for (const [field, value] of Object.entries(effect.values)) {
      if (old.values[field] === value) continue;
      const verb = value > old.values[field] ? 'raised' : 'lowered';
      told.set(`${key}:${field}`, `${verb} ${EFFECTS[effect.type].fields[field].label} of ${label} on ${on} to ${round(value)}`);
    }
  }
  for (const effect of before) {
    if (!after.some(item => item.id === effect.id)) told.set(`effect:${holder}:${effect.id}`, `removed ${EFFECTS[effect.type].label} from ${on}`);
  }
}

/** Adds what differs to `told`, one plain phrase per thing; a later change of the same thing replaces the earlier one. */
export function noteUserChanges(told: Map<string, string>, before: Picture, after: Picture): void {
  const set = (key: string, phrase: string): void => {
    told.delete(key);
    told.set(key, phrase);
  };
  for (const layer of after.layers) {
    const old = before.layers.find(item => item.id === layer.id);
    const name = `"${layer.name}"`;
    const { id, placement, content } = layer;
    if (!old) {
      set(`layer:${id}`, `added ${name}`);
      continue;
    }
    if (old.name !== layer.name) set(`name:${id}`, `renamed "${old.name}" to ${name}`);
    if (old.placement.x !== placement.x || old.placement.y !== placement.y) set(`move:${id}`, `moved ${name}`);
    if (old.placement.width !== placement.width || old.placement.height !== placement.height) set(`size:${id}`, `resized ${name}`);
    if (old.placement.rotation !== placement.rotation) set(`turn:${id}`, `turned ${name} to ${round(placement.rotation)} degrees`);
    if (old.placement.flip !== placement.flip) set(`flip:${id}`, `mirrored ${name}`);
    if (JSON.stringify(old.crop) !== JSON.stringify(layer.crop)) set(`crop:${id}`, `cropped ${name}`);
    if (old.opacity !== layer.opacity) set(`opacity:${id}`, `set the opacity of ${name} to ${round(layer.opacity)}`);
    if (old.blend !== layer.blend) set(`blend:${id}`, `set the blending of ${name} to ${layer.blend}`);
    if (old.hidden !== layer.hidden) set(`hidden:${id}`, `${layer.hidden ? 'hid' : 'showed'} ${name}`);
    if (JSON.stringify(old.content) !== JSON.stringify(content)) {
      const phrase = content.type === 'text'
        ? old.content.type === 'text' && old.content.text !== content.text
          ? `changed the words of ${name} to ${JSON.stringify(short(content.text))}`
          : `changed the text style of ${name}`
        : content.type === 'fill'
          ? `changed the colour of ${name}`
          : `put a new ${content.type === 'video' ? 'recording' : content.type === 'audio' ? 'sound' : 'picture'} in ${name}`;
      set(`content:${id}`, phrase);
    }
    if (old.time && layer.time) {
      const changed = (group: keyof typeof TIME_GROUPS): boolean =>
        TIME_GROUPS[group].some(key => JSON.stringify(old.time![key]) !== JSON.stringify(layer.time![key]));
      const { start, length, track } = layer.time;
      if (changed('time')) set(`time:${id}`, `changed when ${name} shows (now ${round(start)} to ${round(start + length)} s, track ${track})`);
      if (changed('sound')) set(`sound:${id}`, `changed the sound of ${name}`);
      if (changed('motion')) set(`motion:${id}`, `changed how ${name} moves`);
    }
    effectChanges(told, id, name, old.effects, layer.effects);
  }
  for (const layer of before.layers) {
    if (!after.layers.some(item => item.id === layer.id)) set(`layer:${layer.id}`, `deleted "${layer.name}"`);
  }
  const order = (picture: Picture, other: Picture): string =>
    picture.layers.filter(layer => other.layers.some(item => item.id === layer.id)).map(layer => layer.id).join();
  if (order(before, after) !== order(after, before)) set('order', 'changed the order of the layers');
  effectChanges(told, '', 'the whole picture', before.effects, after.effects);
}

export function userChangesText(told: ReadonlyMap<string, string>): string {
  const phrases = [...told.values()];
  if (!phrases.length) return '';
  const shown = phrases.slice(-MAX_TOLD);
  if (phrases.length > shown.length) shown.unshift('made other changes (see creative_picture)');
  const list = shown.length === 1 ? shown[0] : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
  return `The user ${list}. Keep these.`;
}

/* What a marked area covers ---------------------------------------------------------------------------------- */

/** The part of a file that is not transparent, as shares of its size. */
export interface OpaqueBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Cuts a file down to what is visible in it, with a little air for soft edges. */
export function cutoutCrop(opaque: OpaqueBounds, size: { width: number; height: number }): LayerCrop {
  const air = 4;
  return {
    left: Math.max(0, opaque.left - air / size.width),
    top: Math.max(0, opaque.top - air / size.height),
    right: Math.max(0, 1 - opaque.right - air / size.width),
    bottom: Math.max(0, 1 - opaque.bottom - air / size.height),
  };
}

/** Where a layer has to be after its crop changes, so that its pixels stay where they are. */
export function recropped(placement: LayerPlacement, from: LayerCrop, to: LayerCrop): LayerPlacement {
  const old = visible(from);
  const next = visible(to);
  const width = placement.width / old.width;
  const height = placement.height / old.height;
  const dx = (to.left - to.right - from.left + from.right) / 2 * width * (placement.flip ? -1 : 1);
  const dy = (to.top - to.bottom - from.top + from.bottom) / 2 * height;
  const angle = placement.rotation * Math.PI / 180;
  return {
    ...placement,
    x: placement.x + dx * Math.cos(angle) - dy * Math.sin(angle),
    y: placement.y + dx * Math.sin(angle) + dy * Math.cos(angle),
    width: width * next.width,
    height: height * next.height,
  };
}

/** The box a layer's visible pixels take up, turned with it, in 0..1 of the frame. */
function layerBox(layer: Layer, format: CreativeFormat, opaque: OpaqueBounds | undefined): FrameArea | undefined {
  const { crop, placement } = layer;
  const part = visible(crop);
  const share = opaque ?? { left: 0, top: 0, right: 1, bottom: 1 };
  const clamp = (value: number): number => Math.min(1, Math.max(0, value));
  let left = clamp((share.left - crop.left) / part.width);
  let right = clamp((share.right - crop.left) / part.width);
  const top = clamp((share.top - crop.top) / part.height);
  const bottom = clamp((share.bottom - crop.top) / part.height);
  if (right <= left || bottom <= top) return undefined;
  if (placement.flip) [left, right] = [1 - right, 1 - left];
  const angle = placement.rotation * Math.PI / 180;
  const corners = [[left, top], [right, top], [left, bottom], [right, bottom]].map(([u, v]) => {
    const dx = (u - 0.5) * placement.width;
    const dy = (v - 0.5) * placement.height;
    return {
      x: (placement.x + dx * Math.cos(angle) - dy * Math.sin(angle)) / format.width,
      y: (placement.y + dx * Math.sin(angle) + dy * Math.cos(angle)) / format.height,
    };
  });
  const x = Math.max(0, Math.min(...corners.map(corner => corner.x)));
  const y = Math.max(0, Math.min(...corners.map(corner => corner.y)));
  const width = Math.min(1, Math.max(...corners.map(corner => corner.x))) - x;
  const height = Math.min(1, Math.max(...corners.map(corner => corner.y))) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

/** Names of the visible layers under a marked area, topmost first. A layer that fills the frame only counts when alone. */
export function layersUnder(
  area: FrameArea,
  picture: Picture,
  format: CreativeFormat,
  opaque: (file: string) => OpaqueBounds | undefined,
): string[] {
  const found: string[] = [];
  const full: string[] = [];
  const marked = Math.max(area.width * area.height, 0.0001);
  for (const layer of [...picture.layers].reverse()) {
    if (layer.hidden || layer.opacity <= 0 || layer.content.type === 'audio') continue;
    const file = stillFile(layer.content);
    const box = layerBox(layer, format, file === undefined ? undefined : opaque(file));
    if (!box) continue;
    const width = Math.min(box.x + box.width, area.x + Math.max(area.width, 0.01)) - Math.max(box.x, area.x);
    const height = Math.min(box.y + box.height, area.y + Math.max(area.height, 0.01)) - Math.max(box.y, area.y);
    if (width <= 0 || height <= 0 || width * height < 0.25 * Math.min(marked, box.width * box.height)) continue;
    (box.width >= 0.98 && box.height >= 0.98 ? full : found).push(layer.name);
  }
  return found.length ? found.slice(0, 5) : full.slice(0, 1);
}
