/** The creative_* tools and the strict reading of their arguments. The long guide is in processes.ts. */
import type { DelegateToolInfo } from '../delegate/host';
import type { AgentEdit, EffectEdit, FillEdit, LayerEdit } from './edits';
import {
  BLEND_MODES, checkedColor, EASES, EFFECTS, EFFECT_TYPES, MAX_KEYS, MAX_LAYER_NAME, MAX_TEXT, MAX_TRACK, MAX_VIDEO_LENGTH, PASSAGE_TYPES,
  type BlendMode, type EffectType, type MotionKey, type Passage,
} from './picture';
import type { StyleEdit } from './styles';
import type { CaptureView, TextValues } from './types';
import type { TimeEdit } from './videoEdits';

const MAX_LABEL = 140;
const MAX_CODE = 100_000;
const MAX_NAME = 40;
const MAX_SUMMARY = 2000;
const MAX_CHANGE_TITLE = 80;
const MAX_CHANGE_DESCRIPTION = 600;
const MAX_STYLE_EDITS = 20;
const MAX_STYLE_TEXT = 40_000;
const MAX_SAMPLES = 4096;
const MAX_PATH = 1000;
const MAX_EDITS = 40;
const MAX_SUBJECTS = 40;
const REACH = 20_000;
const MAX_FRAME = 500_000;
const MAX_SHEET = 48;
const VIEWS: readonly CaptureView[] = ['camera', 'front', 'back', 'left', 'right', 'top'];
const ACTIONS = ['add', 'change', 'remove', 'duplicate', 'effect', 'remove_effect', 'split', 'close_gap'] as const;

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[] = []): DelegateToolInfo {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}

/** Written from EFFECTS, so it cannot drift from what is accepted. */
const EFFECT_GUIDE = EFFECT_TYPES.map(type => {
  const spec = EFFECTS[type];
  const place = spec.on === 'both' ? 'layer or whole picture' : spec.on === 'layer' ? 'layer only' : 'whole picture only';
  const fields = Object.entries(spec.fields)
    .map(([key, field]) => `${key} ${field.min}..${field.max} (${field.label}, starts ${field.start})`);
  if (spec.color) fields.push(`color #rrggbb (starts ${spec.color})`);
  return `- ${type} (${place}): ${fields.join(', ')}`;
}).join('\n');

const EDIT_GUIDE = `Change the layers of the picture as one visible step, all or nothing. Layers are named by name. Each edit has "do":
- add: name, and one of file (absolute path of a picture), text {text, font, bold, size, color} or fill {color, to, angle}. Optional x, y, width, height, rotation (degrees), flip, crop {left, top, right, bottom as shares 0..1}, opacity, blend (${BLEND_MODES.join(', ')}), hidden, above or below (a layer name; default is on top), effects [{type, ...numbers}].
- change: layer, plus any of those fields, or rename. A new file replaces the pixels and keeps the placement and effects. Text fields you leave out stay.
- remove: layer.
- duplicate: layer, name.
- effect: type, layer (leave it out for the whole picture), on, color, and the numbers of that type as fields of the edit. Adds the effect, or changes the one of that type and keeps the numbers you leave out.
- remove_effect: type, layer.
x and y are the middle of the layer in format pixels. For a picture give width or height and the shape is kept; without either it covers the frame when it has the frame's shape, otherwise it is fitted inside. Lengths are format pixels.
Effects:
${EFFECT_GUIDE}
In a video the layers are clips, and file may also be a recording or a sound. add and change take, in seconds: start, length, track (0..${MAX_TRACK}, higher is in front; sounds count their own), from (where in the recording), speed, volume (0..2), fade_in, fade_out, enter and leave {type: ${PASSAGE_TYPES.join(', ')}; length} (a transition is the enter of the next clip on the same track), keys [{at (from the clip's start), x, y (added pixels), scale, rotation, opacity, ease: ${EASES.join(', ')}}] (replaces all keys). Without start a clip goes after the last one on its track; without track footage goes on track 0, titles and overlays in front and sounds on a free sound track; without length a recording plays to its end and a still lasts 3 s.
- split (video): layer, at (seconds of the video), name (of the second half).
- close_gap (video): at, track, sound (true for a sound track).`;

export const CREATIVE_TOOLS: DelegateToolInfo[] = [
  tool('creative_edit', EDIT_GUIDE, {
    label: { type: 'string', maxLength: MAX_LABEL, description: 'What the user will see change, in plain words.' },
    edits: {
      type: 'array',
      maxItems: MAX_EDITS,
      items: { type: 'object', properties: { do: { type: 'string', enum: [...ACTIONS] } }, required: ['do'] },
    },
    replace_user_edits: { type: 'boolean', description: 'Only when a note the user sent after setting a value asks for it to be replaced.' },
  }, ['label', 'edits']),
  tool('creative_picture', 'Read the picture: every layer with its exact values, what the user set by hand, and the composed picture. Changes nothing. For a video: the clip list, its problems, and the moment at "at" seconds, or with sheet a contact sheet of moments.', {
    layer: { type: 'string', maxLength: MAX_LAYER_NAME, description: 'Show only this layer.' },
    small: { type: 'boolean', description: '256 px on the longest side, to check that it reads when tiny.' },
    at: { type: 'number', description: 'Video: the moment to show, in seconds.' },
    sheet: { type: 'boolean', description: 'Video: many moments in one picture.' },
    from: { type: 'number', description: 'Video sheet: first second.' },
    to: { type: 'number', description: 'Video sheet: last second.' },
  }),
  tool('creative_footage', 'Videos only: look inside a recording or sound file before using it. Returns a sheet of its pictures with their times, its length, size, cuts and loud moments.', {
    file: { type: 'string', maxLength: MAX_PATH, description: 'Absolute path or @mention.' },
    from: { type: 'number', description: 'First second.' },
    to: { type: 'number', description: 'Last second.' },
    count: { type: 'integer', minimum: 1, maximum: MAX_SHEET, description: 'Pictures in the sheet.' },
  }, ['file']),
  tool('creative_stage', '3D scene: run Python as one visible step. Returns what it printed, the subjects, the checks and the new look at the scene.', {
    label: { type: 'string', maxLength: MAX_LABEL, description: 'What the user will see change, in plain words.' },
    code: { type: 'string', maxLength: MAX_CODE, description: 'The script.' },
  }, ['label', 'code']),
  tool('creative_look', '3D scene: get a view of it without changing anything or adding a step. Opens the scene if needed; the first call also explains the helpers.', {
    view: { type: 'string', enum: [...VIEWS], description: 'Default: camera.' },
    subject: { type: 'string', description: 'Frame only this subject.' },
    small: { type: 'boolean', description: '256 px on the longest side, to check that it reads when tiny.' },
    frame: { type: 'integer', description: 'Frame of the scene animation to show.' },
  }),
  tool('creative_render', '3D scene: render it into a layer of the picture at the exact format size, as one visible step. A new layer covers the frame; an existing one gets new pixels and keeps its placement and effects. In a video, give first and last (or from and to) to render that span of the scene animation into a clip named layer; rendering the name again replaces its pictures.', {
    layer: { type: 'string', maxLength: MAX_LAYER_NAME, description: 'Name of the layer to make or to redo.' },
    label: { type: 'string', maxLength: MAX_LABEL, description: 'What the user will see change, in plain words.' },
    subjects: { type: 'array', items: { type: 'string' }, maxItems: MAX_SUBJECTS, description: 'Render only these subjects, on a transparent background.' },
    samples: { type: 'integer', minimum: 1, maximum: MAX_SAMPLES },
    first: { type: 'integer', description: 'Video: first scene frame.' },
    last: { type: 'integer', description: 'Video: last scene frame.' },
    from: { type: 'number', description: 'Video: instead of first, in seconds of the scene (0 is frame 1).' },
    to: { type: 'number', description: 'Video: instead of last, in seconds.' },
    draft: { type: 'boolean', description: 'Video: half size and few samples, for a rough pass.' },
    start: { type: 'number', description: 'Video: where the clip goes, in seconds.' },
    track: { type: 'integer', minimum: 0, maximum: MAX_TRACK },
  }, ['layer', 'label']),
  tool('creative_milestone', 'Save the layers, and the 3D scene if there is one, under a name in the milestone strip. The same name replaces the old one.', {
    name: { type: 'string', maxLength: MAX_NAME },
  }, ['name']),
  tool('creative_restore', 'Go back to a saved milestone. What the user changed since then is kept.', {
    name: { type: 'string', maxLength: MAX_NAME },
  }, ['name']),
  tool('creative_finish', 'End the work. Unify saves the final picture from the layers; refused when no layer is visible. A video is not exported: it is refused when empty, and its problems are listed once.', {
    summary: { type: 'string', description: 'One or two sentences on what was made.' },
  }, ['summary']),
  tool('creative_suggest_style', 'Suggest a change to the style you work in, for something the user taught you that should hold for every later piece in it. The user sees it in the chat and accepts or declines it; nothing is written before that. Do not wait for the answer.', {
    title: { type: 'string', maxLength: MAX_CHANGE_TITLE, description: 'A few plain words, such as "Keep faces out of shadow".' },
    description: { type: 'string', maxLength: MAX_CHANGE_DESCRIPTION, description: 'One to three plain sentences: what will be different from now on and what the user said that made you think so. No file names.' },
    changes: {
      type: 'array',
      maxItems: MAX_STYLE_EDITS,
      description: 'Small edits of .md or .txt files of the style: {path, find, replace} where find is there exactly once, or {path, content} for a new file. Applied in order.',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative to the style, such as STYLE.md.' },
          find: { type: 'string' },
          replace: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path'],
      },
    },
  }, ['title', 'description', 'changes']),
];

export const isCreativeTool = (name: string): boolean => CREATIVE_TOOLS.some(item => item.name === name);

export type CreativeCall =
  | { tool: 'creative_edit'; label: string; edits: AgentEdit[]; replaceYours: boolean }
  | { tool: 'creative_picture'; layer?: string; small: boolean; at?: number; sheet?: boolean; from?: number; to?: number }
  | { tool: 'creative_footage'; file: string; from?: number; to?: number; count?: number }
  | { tool: 'creative_stage'; label: string; code: string }
  | { tool: 'creative_look'; view: CaptureView; subject?: string; small: boolean; frame?: number }
  | {
    tool: 'creative_render';
    layer: string;
    label: string;
    subjects?: string[];
    samples?: number;
    /** A span of the scene's animation, in frames or in seconds. Without it a single picture is rendered. */
    first?: number;
    last?: number;
    from?: number;
    to?: number;
    draft?: boolean;
    start?: number;
    track?: number;
  }
  | { tool: 'creative_milestone'; name: string }
  | { tool: 'creative_restore'; name: string }
  | { tool: 'creative_finish'; summary: string }
  | { tool: 'creative_suggest_style'; title: string; description: string; changes: StyleEdit[] };

export type ParsedCall = { ok: true; call: CreativeCall } | { ok: false; error: string };

type Args = Record<string, unknown>;

function required(args: Args, key: string, most: number): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`"${key}" is required and must be text.`);
  if (value.length > most) throw new Error(`"${key}" is too long (at most ${most} characters).`);
  return value;
}

const optional = (args: Args, key: string, most: number): string | undefined =>
  args[key] === undefined ? undefined : required(args, key, most).trim();

function within(value: unknown, key: string, least: number, most: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < least || value > most) {
    throw new Error(`"${key}" must be a number from ${least} to ${most}.`);
  }
  return value;
}

function flag(args: Args, key: string): boolean | undefined {
  const value = args[key];
  if (value !== undefined && typeof value !== 'boolean') throw new Error(`"${key}" must be true or false.`);
  return value;
}

function object(value: unknown, key: string): Args {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`"${key}" must be an object.`);
  return value as Args;
}

function known(args: Args, keys: readonly string[]): void {
  const unknown = Object.keys(args).find(key => !keys.includes(key));
  if (unknown !== undefined) throw new Error(`Unknown argument "${unknown}". Use: ${keys.join(', ')}.`);
}

function effectType(args: Args): EffectType {
  if (!EFFECT_TYPES.includes(args.type as EffectType)) throw new Error(`"type" must be one of ${EFFECT_TYPES.join(', ')}.`);
  return args.type as EffectType;
}

/** `extra` are the keys beside the effect's own. */
function effectEdit(args: Args, extra: readonly string[] = []): EffectEdit {
  const type = effectType(args);
  const spec = EFFECTS[type];
  known(args, [...extra, 'type', 'on', ...(spec.color ? ['color'] : []), ...Object.keys(spec.fields)]);
  const values: Record<string, number> = {};
  for (const [key, field] of Object.entries(spec.fields)) {
    if (args[key] !== undefined) values[key] = within(args[key], key, field.min, field.max);
  }
  const on = flag(args, 'on');
  return {
    type,
    ...(on === undefined ? {} : { on }),
    ...(args.color === undefined ? {} : { color: checkedColor(args.color) }),
    values,
  };
}

function textValues(value: unknown): TextValues {
  const args = object(value, 'text');
  known(args, ['text', 'font', 'bold', 'size', 'color']);
  const bold = flag(args, 'bold');
  return {
    ...(args.text === undefined ? {} : { text: required(args, 'text', MAX_TEXT) }),
    ...(args.font === undefined ? {} : { font: required(args, 'font', 80).trim() }),
    ...(bold === undefined ? {} : { bold }),
    ...(args.size === undefined ? {} : { size: within(args.size, 'size', 4, 2000) }),
    ...(args.color === undefined ? {} : { color: checkedColor(args.color) }),
  };
}

function fillEdit(value: unknown): FillEdit {
  const args = object(value, 'fill');
  known(args, ['color', 'to', 'angle']);
  return {
    color: checkedColor(args.color, '"fill.color"'),
    ...(args.to === undefined ? {} : { to: checkedColor(args.to, '"fill.to"') }),
    ...(args.angle === undefined ? {} : { angle: within(args.angle, 'angle', -360, 360) }),
  };
}

const TIME_NUMBERS = {
  start: ['start', 0, MAX_VIDEO_LENGTH],
  length: ['length', 0.01, MAX_VIDEO_LENGTH],
  track: ['track', 0, MAX_TRACK],
  from: ['from', 0, 86_400],
  speed: ['speed', 0.1, 10],
  volume: ['volume', 0, 2],
  fade_in: ['fadeIn', 0, MAX_VIDEO_LENGTH],
  fade_out: ['fadeOut', 0, MAX_VIDEO_LENGTH],
} as const;
const TIME_KEYS = [...Object.keys(TIME_NUMBERS), 'enter', 'leave', 'keys'];
const LAYER_KEYS = ['file', 'text', 'fill', 'x', 'y', 'width', 'height', 'rotation', 'flip', 'crop', 'opacity', 'blend', 'hidden', 'above', 'below', 'effects', ...TIME_KEYS];
const NUMBERS = {
  x: [-REACH, REACH],
  y: [-REACH, REACH],
  width: [2, REACH],
  height: [2, REACH],
  rotation: [-360, 360],
  opacity: [0, 1],
} as const;

function passage(value: unknown, key: string): Partial<Passage> {
  const args = object(value, key);
  known(args, ['type', 'length']);
  if (!PASSAGE_TYPES.includes(args.type as Passage['type'])) throw new Error(`"${key}.type" must be one of ${PASSAGE_TYPES.join(', ')}.`);
  return {
    type: args.type as Passage['type'],
    ...(args.length === undefined ? {} : { length: within(args.length, `${key}.length`, 0.05, 10) }),
  };
}

function motionKey(value: unknown): Partial<MotionKey> {
  const args = object(value, 'keys');
  known(args, ['at', 'x', 'y', 'scale', 'rotation', 'opacity', 'ease']);
  const ease = args.ease;
  if (ease !== undefined && !EASES.includes(ease as MotionKey['ease'])) throw new Error(`"ease" must be one of ${EASES.join(', ')}.`);
  const numbers = Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'ease')
    .map(([key, number]) => [key, within(number, `keys.${key}`, -36_000, 36_000)]));
  if (numbers.at === undefined) throw new Error('Every key needs "at".');
  return { ...numbers, ...(ease === undefined ? {} : { ease: ease as MotionKey['ease'] }) };
}

function timeEdit(args: Args): TimeEdit | undefined {
  const time: Record<string, unknown> = {};
  for (const [key, [field, least, most]] of Object.entries(TIME_NUMBERS)) {
    if (args[key] !== undefined) time[field] = within(args[key], key, least, most);
  }
  if (time.track !== undefined && !Number.isInteger(time.track)) throw new Error('"track" must be a whole number.');
  if (args.enter !== undefined) time.enter = passage(args.enter, 'enter');
  if (args.leave !== undefined) time.leave = passage(args.leave, 'leave');
  if (args.keys !== undefined) {
    if (!Array.isArray(args.keys) || args.keys.length > MAX_KEYS) throw new Error(`"keys" must be a list of at most ${MAX_KEYS}.`);
    time.keys = args.keys.map(motionKey);
  }
  return Object.keys(time).length ? time as TimeEdit : undefined;
}

function layerEdit(args: Args): LayerEdit {
  const edit: LayerEdit = {};
  for (const [key, [least, most]] of Object.entries(NUMBERS)) {
    if (args[key] !== undefined) edit[key as keyof typeof NUMBERS] = within(args[key], key, least, most);
  }
  if (['file', 'text', 'fill'].filter(key => args[key] !== undefined).length > 1) throw new Error('Give only one of "file", "text" and "fill".');
  if (args.file !== undefined) edit.file = required(args, 'file', MAX_PATH).trim();
  if (args.text !== undefined) edit.text = textValues(args.text);
  if (args.fill !== undefined) edit.fill = fillEdit(args.fill);
  const flip = flag(args, 'flip');
  if (flip !== undefined) edit.flip = flip;
  const hidden = flag(args, 'hidden');
  if (hidden !== undefined) edit.hidden = hidden;
  if (args.crop !== undefined) {
    const crop = object(args.crop, 'crop');
    known(crop, ['left', 'top', 'right', 'bottom']);
    edit.crop = Object.fromEntries(Object.entries(crop).map(([key, value]) => [key, within(value, `crop.${key}`, 0, 0.98)]));
  }
  if (args.blend !== undefined) {
    if (!BLEND_MODES.includes(args.blend as BlendMode)) throw new Error(`"blend" must be one of ${BLEND_MODES.join(', ')}.`);
    edit.blend = args.blend as BlendMode;
  }
  const above = optional(args, 'above', MAX_LAYER_NAME);
  const below = optional(args, 'below', MAX_LAYER_NAME);
  if (above && below) throw new Error('Give "above" or "below", not both.');
  if (above) edit.above = above;
  if (below) edit.below = below;
  if (args.effects !== undefined) {
    if (!Array.isArray(args.effects)) throw new Error('"effects" must be a list.');
    edit.effects = args.effects.map(item => effectEdit(object(item, 'effects')));
    if (new Set(edit.effects.map(item => item.type)).size < edit.effects.length) throw new Error('List each effect type once.');
  }
  const time = timeEdit(args);
  if (time) edit.time = time;
  return edit;
}

function agentEdit(args: Args): AgentEdit {
  const layer = (): string => required(args, 'layer', MAX_LAYER_NAME).trim();
  const onLayer = (): { layer?: string } => args.layer === undefined ? {} : { layer: layer() };
  switch (args.do) {
    case 'add': {
      known(args, ['do', 'name', ...LAYER_KEYS]);
      const edit = layerEdit(args);
      if (edit.file === undefined && edit.text === undefined && edit.fill === undefined) throw new Error('A new layer needs "file", "text" or "fill".');
      if (edit.text && !edit.text.text) throw new Error('"text.text" is required for a new text layer.');
      return { ...edit, do: 'add', name: required(args, 'name', MAX_LAYER_NAME).trim() };
    }
    case 'change': {
      known(args, ['do', 'layer', 'rename', ...LAYER_KEYS]);
      const rename = optional(args, 'rename', MAX_LAYER_NAME);
      return { ...layerEdit(args), do: 'change', layer: layer(), ...(rename ? { rename } : {}) };
    }
    case 'remove':
      known(args, ['do', 'layer']);
      return { do: 'remove', layer: layer() };
    case 'duplicate': {
      known(args, ['do', 'layer', 'name']);
      const name = optional(args, 'name', MAX_LAYER_NAME);
      return { do: 'duplicate', layer: layer(), ...(name ? { name } : {}) };
    }
    case 'effect':
      return { ...effectEdit(args, ['do', 'layer']), do: 'effect', ...onLayer() };
    case 'remove_effect':
      known(args, ['do', 'layer', 'type']);
      return { do: 'remove_effect', type: effectType(args), ...onLayer() };
    case 'split': {
      known(args, ['do', 'layer', 'at', 'name']);
      const name = optional(args, 'name', MAX_LAYER_NAME);
      return { do: 'split', layer: layer(), at: within(args.at, 'at', 0, MAX_VIDEO_LENGTH), ...(name ? { name } : {}) };
    }
    case 'close_gap':
      known(args, ['do', 'at', 'track', 'sound']);
      return {
        do: 'close_gap',
        at: within(args.at, 'at', 0, MAX_VIDEO_LENGTH),
        track: Math.round(within(args.track ?? 0, 'track', 0, MAX_TRACK)),
        sound: flag(args, 'sound') === true,
      };
    default:
      throw new Error(`"do" must be one of ${ACTIONS.join(', ')}.`);
  }
}

function agentEdits(value: unknown): AgentEdit[] {
  if (!Array.isArray(value) || !value.length) throw new Error('"edits" must be a list with at least one edit.');
  if (value.length > MAX_EDITS) throw new Error(`At most ${MAX_EDITS} edits fit in one step.`);
  return value.map((item, index) => {
    try { return agentEdit(object(item, 'edits')); }
    catch (error) { throw new Error(`Edit ${index + 1}: ${(error as Error).message}`); }
  });
}

/** The given whole numbers or seconds. */
function numbers(args: Args, ranges: Record<string, [number, number, boolean?]>): Record<string, number> {
  const found: Record<string, number> = {};
  for (const [key, [least, most, whole]] of Object.entries(ranges)) {
    if (args[key] === undefined) continue;
    found[key] = within(args[key], key, least, most);
    if (whole && !Number.isInteger(found[key])) throw new Error(`"${key}" must be a whole number.`);
  }
  return found;
}

const SPAN: Record<string, [number, number]> = { from: [0, 86_400], to: [0, 86_400] };

function styleEdits(value: unknown): StyleEdit[] {
  if (!Array.isArray(value) || !value.length) throw new Error('"changes" must be a list with at least one change.');
  if (value.length > MAX_STYLE_EDITS) throw new Error(`At most ${MAX_STYLE_EDITS} changes fit in one suggestion.`);
  return value.map((item, index) => {
    try {
      const args = object(item, 'changes');
      known(args, ['path', 'find', 'replace', 'content']);
      const path = required(args, 'path', MAX_PATH).trim();
      if (args.content !== undefined) {
        if (args.find !== undefined || args.replace !== undefined) throw new Error('Give "content" for a new file, or "find" and "replace".');
        return { path, content: required(args, 'content', MAX_STYLE_TEXT) };
      }
      if (typeof args.replace !== 'string' || args.replace.length > MAX_STYLE_TEXT) throw new Error(`"replace" must be text of at most ${MAX_STYLE_TEXT} characters.`);
      return { path, find: required(args, 'find', MAX_STYLE_TEXT), replace: args.replace };
    } catch (error) { throw new Error(`Change ${index + 1}: ${(error as Error).message}`); }
  });
}

const PARSERS: Record<string, (args: Args) => CreativeCall> = {
  creative_edit: args => {
    known(args, ['label', 'edits', 'replace_user_edits']);
    return {
      tool: 'creative_edit',
      label: required(args, 'label', MAX_LABEL).trim(),
      edits: agentEdits(args.edits),
      replaceYours: flag(args, 'replace_user_edits') === true,
    };
  },
  creative_picture: args => {
    known(args, ['layer', 'small', 'at', 'sheet', 'from', 'to']);
    const layer = optional(args, 'layer', MAX_LAYER_NAME);
    const sheet = flag(args, 'sheet');
    return {
      tool: 'creative_picture',
      ...(layer ? { layer } : {}),
      small: flag(args, 'small') === true,
      ...numbers(args, { at: [0, MAX_VIDEO_LENGTH], ...SPAN }),
      ...(sheet === undefined ? {} : { sheet }),
    };
  },
  creative_footage: args => {
    known(args, ['file', 'from', 'to', 'count']);
    return {
      tool: 'creative_footage',
      file: required(args, 'file', MAX_PATH).trim(),
      ...numbers(args, { ...SPAN, count: [1, MAX_SHEET, true] }),
    };
  },
  creative_stage: args => {
    known(args, ['label', 'code']);
    return { tool: 'creative_stage', label: required(args, 'label', MAX_LABEL).trim(), code: required(args, 'code', MAX_CODE) };
  },
  creative_look: args => {
    known(args, ['view', 'subject', 'small', 'frame']);
    const view = args.view ?? 'camera';
    if (!VIEWS.includes(view as CaptureView)) throw new Error(`"view" must be one of ${VIEWS.join(', ')}.`);
    const subject = args.subject === undefined ? undefined : required(args, 'subject', MAX_LABEL);
    return {
      tool: 'creative_look',
      view: view as CaptureView,
      ...(subject ? { subject } : {}),
      small: flag(args, 'small') === true,
      ...numbers(args, { frame: [-MAX_FRAME, MAX_FRAME, true] }),
    };
  },
  creative_render: args => {
    known(args, ['layer', 'label', 'subjects', 'samples', 'first', 'last', 'from', 'to', 'draft', 'start', 'track']);
    const span = numbers(args, {
      first: [-MAX_FRAME, MAX_FRAME, true],
      last: [-MAX_FRAME, MAX_FRAME, true],
      ...SPAN,
      start: [0, MAX_VIDEO_LENGTH],
      track: [0, MAX_TRACK, true],
    });
    const framed = span.first !== undefined || span.last !== undefined;
    const timed = span.from !== undefined || span.to !== undefined;
    if (framed && (span.first === undefined || span.last === undefined || span.last < span.first)) {
      throw new Error('Give "first" and "last", with last not before first.');
    }
    if (timed && (framed || span.from === undefined || span.to === undefined || span.to <= span.from)) {
      throw new Error('Give "from" and "to" in seconds instead of frames, with to after from.');
    }
    if ((framed || timed) && args.subjects !== undefined) throw new Error('"subjects" is only for a single picture.');
    const draft = flag(args, 'draft');
    const samples = args.samples === undefined ? undefined : within(args.samples, 'samples', 1, MAX_SAMPLES);
    if (samples !== undefined && !Number.isInteger(samples)) throw new Error('"samples" must be a whole number.');
    const { subjects } = args;
    if (subjects !== undefined && (!Array.isArray(subjects) || !subjects.length || subjects.length > MAX_SUBJECTS
      || !subjects.every(name => typeof name === 'string' && name.trim()))) {
      throw new Error('"subjects" must be a list of subject names.');
    }
    return {
      tool: 'creative_render',
      layer: required(args, 'layer', MAX_LAYER_NAME).trim(),
      label: required(args, 'label', MAX_LABEL).trim(),
      ...(subjects ? { subjects: subjects as string[] } : {}),
      ...(samples !== undefined ? { samples } : {}),
      ...span,
      ...(draft === undefined ? {} : { draft }),
    };
  },
  creative_milestone: args => {
    known(args, ['name']);
    return { tool: 'creative_milestone', name: required(args, 'name', MAX_NAME).trim() };
  },
  creative_restore: args => {
    known(args, ['name']);
    return { tool: 'creative_restore', name: required(args, 'name', MAX_NAME).trim() };
  },
  creative_finish: args => {
    known(args, ['summary']);
    return { tool: 'creative_finish', summary: required(args, 'summary', MAX_SUMMARY).trim() };
  },
  creative_suggest_style: args => {
    known(args, ['title', 'description', 'changes']);
    return {
      tool: 'creative_suggest_style',
      title: required(args, 'title', MAX_CHANGE_TITLE).replace(/\s+/g, ' ').trim(),
      description: required(args, 'description', MAX_CHANGE_DESCRIPTION).trim(),
      changes: styleEdits(args.changes),
    };
  },
};

export function parseCreativeCall(name: string, args: Args): ParsedCall {
  if (!Object.hasOwn(PARSERS, name)) return { ok: false, error: `There is no tool "${name}".` };
  try { return { ok: true, call: PARSERS[name](args ?? {}) }; }
  catch (error) { return { ok: false, error: (error as Error).message }; }
}
