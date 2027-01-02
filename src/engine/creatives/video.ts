/**
 * What only videos need: bringing recordings in, the flat picture of a moment, what the agent sees of a video or a
 * recording, rendering a span of the 3D scene into a clip and exporting. The manager keeps the records and the picture.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { basename, extname, isAbsolute, join } from 'node:path';
import { resolveMentions } from './assets';
import type { Pixels } from './compose';
import { describeLayer, describeVideo, layerNamed } from './edits';
import {
  applyChanges, emptyPicture, newLayer,
  type AudioContent, type ChangeContext, type ImageContent, type LayerContent, type LayerPlacement, type Picture,
  type PictureChange, type VideoContent,
} from './picture';
import type { CreativesHost, Footage, VideoJob, VideoTools } from './ports';
import type { CreativeCall } from './tools';
import { clipsOf, endFrame, firstFrame, isSound, videoFrames, type Clip } from './timeline';
import {
  MAX_FORMAT_SIZE, MIN_FORMAT_SIZE, PREVIEW_LONG_SIDE, VIDEO_FORMATS, VIDEO_RATES,
  type ClipInMaking, type Creative, type CreativeFormat, type CreativePush, type SceneCommand, type SceneSession,
} from './types';
import { fittedTime, placedTime, seconds, videoWarnings } from './videoEdits';

export const NEEDS_TOOLS = 'Videos need the video tools. Install them from the Creatives screen.';

const RENDER_TIMEOUT_MS = 30 * 60_000;
const FRAME_TIMEOUT_MS = 60_000;
const MAX_RENDER_FRAMES = 20_000;
const DRAFT_SAMPLES = 8;
const PROGRESS_MS = 100;
const WATCH_MS = 500;
const MAKING_SIDE = 320;
const SHEET_SIDE = 384;
const SMALL_SHEET_SIDE = 256;
const FOOTAGE_COUNT = 12;

const IMAGE_FILE = /^\.(png|jpe?g|webp|gif|bmp|tiff?|avif)$/;
const SOUND_FILE = /^\.(mp3|wav|ogg|flac|m4a|aac|opus|wma)$/;
const VIDEO_FILE = /^\.(mp4|mov|webm|mkv|avi|m4v|wmv|mpe?g)$/;

export interface VideoEntry {
  record: Creative;
  removed: boolean;
  making: Map<string, ClipInMaking>;
  /** Aborted when the agent's work is cancelled, then replaced. */
  turn: AbortController;
  /** Aborted when the creative is deleted or Unify closes. */
  gone: AbortController;
  exporting?: AbortController;
}

export interface Outcome {
  lines: string[];
  images?: { data: string; mimeType: 'image/png' | 'image/jpeg' }[];
  isError?: boolean;
}

export interface Imported {
  content: ImageContent | VideoContent | AudioContent;
  /** Call once the creative with the finished clip was sent, or when it will not be. */
  done(): void;
}

export interface VideoDeps<E extends VideoEntry> {
  host: CreativesHost;
  tools: VideoTools;
  folder(entry: E): string;
  push(message: CreativePush): void;
  importPicture(entry: E, from: string): Promise<ImageContent>;
  /** A running session with the scene saved to a file. */
  session(entry: E): Promise<SceneSession>;
  closeSession(entry: E): Promise<void>;
  command(entry: E, session: SceneSession, message: SceneCommand, timeoutMs: number): Promise<unknown>;
  setNow(entry: E, text: string): void;
  agentContext(entry: E): ChangeContext;
  publish(entry: E, label: string, next: Picture, changes: PictureChange[], lines: string[]): Promise<Outcome>;
}

export function checkedVideoFormat(format: CreativeFormat | undefined): CreativeFormat {
  const preset = VIDEO_FORMATS.find(item => item.id === format?.id);
  if (preset) return { ...preset };
  const fits = (size: number): boolean => Number.isInteger(size) && size % 2 === 0 && size >= MIN_FORMAT_SIZE && size <= MAX_FORMAT_SIZE;
  if (format?.id !== 'custom' || !fits(format.width) || !fits(format.height)) {
    throw new Error(`Use even sizes from ${MIN_FORMAT_SIZE} to ${MAX_FORMAT_SIZE} pixels.`);
  }
  const { width, height, fps = 30 } = format;
  if (!VIDEO_RATES.includes(fps)) throw new Error(`Use ${VIDEO_RATES.join(', ')} pictures per second.`);
  return { id: 'custom', label: `Custom ${width} x ${height}`, width, height, fps };
}

export const isImagePath = (file: string): boolean => IMAGE_FILE.test(extname(file).toLowerCase());
export const isSoundPath = (file: string): boolean => SOUND_FILE.test(extname(file).toLowerCase());

const jpeg = (data: string) => ({ data, mimeType: 'image/jpeg' as const });

const visualClips = (picture: Picture): Clip[] =>
  clipsOf(picture).filter(clip => !clip.hidden && !isSound(clip.content))
    .sort((first, second) => first.time.start - second.time.start);

const middle = (clip: Clip, fps: number): number =>
  Math.max(0, Math.floor((firstFrame(clip.time, fps) + endFrame(clip.time, fps) - 1) / 2));

/** Nearly nothing but black or see-through. */
function isDark({ data }: Pixels): boolean {
  let sum = 0;
  let count = 0;
  for (let at = 0; at < data.length; at += 4 * 16) {
    sum += (data[at] * 0.3 + data[at + 1] * 0.6 + data[at + 2] * 0.1) * data[at + 3] / 255;
    count++;
  }
  return !count || sum / count < 12;
}

/**
 * One telling picture of a video: the middle of the first of `focus` that shows, otherwise of the first clip that is not
 * empty or dark.
 */
export async function flatStill(
  tools: VideoTools,
  job: VideoJob,
  focus: readonly string[],
  longSide: number,
  signal?: AbortSignal,
): Promise<{ pixels: Pixels; moment: number }> {
  const fps = job.format.fps!;
  const clips = visualClips(job.picture);
  const touched = clips.find(clip => focus.includes(clip.id));
  const frames = touched ? [middle(touched, fps)] : clips.slice(0, 6).map(clip => middle(clip, fps));
  if (!frames.length) frames.push(0);
  let first: { pixels: Pixels; moment: number } | undefined;
  for (const frame of frames) {
    const [pixels] = await tools.stills(job, [frame], longSide, signal);
    const found = { pixels, moment: seconds(frame / fps) };
    if (!isDark(pixels)) return found;
    first ??= found;
  }
  return first!;
}

/** Same-sized pictures side by side in rows, with a dark gap. */
export function grid(cells: readonly Pixels[], columns = Math.min(4, Math.ceil(Math.sqrt(cells.length)))): Pixels {
  const gap = 6;
  const { width: cellWidth, height: cellHeight } = cells[0];
  const rows = Math.ceil(cells.length / columns);
  const width = columns * cellWidth + (columns - 1) * gap;
  const height = rows * cellHeight + (rows - 1) * gap;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let at = 0; at < data.length; at += 4) data.set([40, 40, 44, 255], at);
  cells.forEach((cell, index) => {
    const left = index % columns * (cellWidth + gap);
    const top = Math.floor(index / columns) * (cellHeight + gap);
    for (let y = 0; y < Math.min(cell.height, cellHeight); y++) {
      const row = cell.data.subarray(y * cell.width * 4, (y * cell.width + Math.min(cell.width, cellWidth)) * 4);
      data.set(row, ((top + y) * width + left) * 4);
    }
  });
  return { width, height, data };
}

/** Where the loud parts are, in seconds, at least a second apart. */
function loudMoments({ loudness, loudnessStep }: Footage, from: number, to: number): number[] {
  const inside = loudness.map((value, index) => ({ value, at: index * loudnessStep }))
    .filter(item => item.at >= from && item.at <= to);
  const peak = inside.reduce((most, item) => Math.max(most, item.value), 0);
  const found: number[] = [];
  for (const { value, at } of [...inside].sort((first, second) => second.value - first.value)) {
    if (found.length >= 8 || value < Math.max(0.15, peak * 0.6)) break;
    if (found.every(other => Math.abs(other - at) >= 1)) found.push(at);
  }
  return found.sort((first, second) => first - second);
}

function footageText(footage: Footage, name: string, from: number, to: number): string[] {
  const { info, sheet, cuts } = footage;
  const times = (list: readonly number[]): string => list.map(value => `${seconds(value)} s`).join(', ');
  const size = info.width ? `, ${info.width} x ${info.height}, ${seconds(info.fps)} fps, ${info.sound ? 'with' : 'no'} sound` : ', sound only';
  const loud = loudMoments(footage, from, to);
  return [
    `${name}: ${seconds(info.duration)} s${size}.`,
    ...(sheet ? [`Pictures, left to right, top to bottom: ${times(sheet.times)}.`] : []),
    ...(info.width ? [cuts.length ? `Cuts at ${times(cuts.slice(0, 60))}.` : 'No cuts.'] : []),
    ...(info.sound ? [loud.length ? `Loud moments at ${times(loud)}.` : 'No loud moments.'] : []),
  ];
}

export function videoWork<E extends VideoEntry>(deps: VideoDeps<E>) {
  const { host, tools } = deps;
  const mediaFolder = (entry: E): string => join(deps.folder(entry), 'media');
  const jobOf = (entry: E, picture: Picture): VideoJob => ({ picture, format: entry.record.format, folder: deps.folder(entry) });
  const agentSignal = (entry: E): AbortSignal => AbortSignal.any([entry.turn.signal, entry.gone.signal]);

  async function requireTools(): Promise<void> {
    if (!(await tools.find()).ready) throw new Error(NEEDS_TOOLS);
  }

  function pushMaking(entry: E): void {
    if (!entry.removed) deps.push({ type: 'creativeMaking', id: entry.record.id, clips: [...entry.making.values()].map(item => ({ ...item })) });
  }

  /** A clip the timeline draws while it is still being made. */
  function making(entry: E, clip: Omit<ClipInMaking, 'id'>) {
    const id = randomUUID();
    entry.making.set(id, { id, ...clip });
    pushMaking(entry);
    let sent = 0;
    return {
      update(done: number, frame?: string): void {
        const item = entry.making.get(id);
        if (!item) return;
        item.done = Math.min(1, Math.max(0, done));
        if (frame) item.frame = frame;
        if (!frame && Date.now() - sent < PROGRESS_MS) return;
        sent = Date.now();
        pushMaking(entry);
      },
      remove(): void {
        if (entry.making.delete(id)) pushMaking(entry);
      },
    };
  }

  /** A picture, a recording or a sound from a file. Recordings take a while, so the timeline shows where they will be. */
  async function importContent(
    entry: E,
    from: string,
    where: { name: string; time: ClipInMaking['time'] },
    signal: AbortSignal,
  ): Promise<Imported> {
    if (!isAbsolute(from)) throw new Error('"file" must be an absolute path.');
    if (!statSync(from, { throwIfNoEntry: false })?.isFile()) throw new Error(`There is no file at ${from}.`);
    const picture = async (): Promise<Imported> => ({ content: await deps.importPicture(entry, from), done: () => {} });
    if (isImagePath(from)) return picture();
    const extension = extname(from).toLowerCase();
    if (!SOUND_FILE.test(extension) && !VIDEO_FILE.test(extension)) {
      try { return await picture(); }
      catch { /* not a picture, so try it as a recording */ }
    }
    await requireTools();
    const shown = making(entry, { ...where, label: 'Bringing in', ...(isSoundPath(from) ? { sound: true } : {}) });
    try {
      await mkdir(mediaFolder(entry), { recursive: true });
      const content = await tools.importMedia(from, mediaFolder(entry), { signal, onProgress: done => shown.update(done) });
      return { content, done: shown.remove };
    } catch (error) {
      shown.remove();
      throw error;
    }
  }

  /** The clips as text with their problems, and one moment or a sheet of moments. */
  async function readBack(entry: E, call: Extract<CreativeCall, { tool: 'creative_picture' }>): Promise<Outcome> {
    const picture = entry.record.picture ?? emptyPicture();
    const format = entry.record.format;
    const fps = format.fps!;
    const only = call.layer === undefined ? undefined : layerNamed(picture, call.layer);
    const warnings = videoWarnings(picture, fps);
    const total = videoFrames(picture, fps);
    const lines = only
      ? [describeLayer(only)]
      : [
        ...describeVideo(picture, format),
        ...(clipsOf(picture).length ? [`The video lasts ${seconds(total / fps)} s.`] : []),
        ...warnings.map(warning => `Warning: ${warning}`),
      ];
    if (!clipsOf(picture).length || (only && (only.content.type === 'audio' || !only.time))) return { lines };
    const job = jobOf(entry, only ? { ...emptyPicture(), layers: [{ ...only, hidden: false, blend: 'normal' }] } : picture);
    const signal = agentSignal(entry);
    let pixels: Pixels;
    if (call.sheet) {
      const from = Math.min(call.from ?? (only?.time?.start ?? 0), total / fps);
      const to = Math.min(call.to ?? (only?.time ? only.time.start + only.time.length : total / fps), total / fps);
      if (to <= from) throw new Error('"to" must be after "from", inside the video.');
      const count = Math.max(4, Math.min(16, Math.ceil((to - from) * 2)));
      const frames = Array.from({ length: count }, (_, index) => Math.floor((from + (index + 0.5) * (to - from) / count) * fps));
      pixels = grid(await tools.stills(job, frames, call.small ? SMALL_SHEET_SIDE : SHEET_SIDE, signal));
      lines.push(`Sheet, left to right, top to bottom: ${frames.map(frame => `${seconds(frame / fps)} s`).join(', ')}.`);
    } else {
      const longSide = call.small ? SMALL_SHEET_SIDE : PREVIEW_LONG_SIDE;
      if (call.at === undefined) {
        const still = await flatStill(tools, job, only ? [only.id] : [], longSide, signal);
        pixels = still.pixels;
        lines.push(`Shown: ${still.moment} s.`);
      } else {
        const frame = Math.max(0, Math.min(total - 1, Math.floor(call.at * fps)));
        [pixels] = await tools.stills(job, [frame], longSide, signal);
        lines.push(`Shown: ${seconds(frame / fps)} s.`);
      }
    }
    const file = join(deps.folder(entry), `look-${randomUUID()}.jpg`);
    try {
      await mkdir(deps.folder(entry), { recursive: true });
      await host.writePixels(pixels, file);
      return { lines, images: [jpeg(await readFile(file, 'base64'))] };
    } finally {
      await rm(file, { force: true }).catch(() => {});
    }
  }

  async function sourceFile(entry: E, given: string): Promise<string> {
    const { project } = entry.record;
    if (isAbsolute(given)) return given;
    if (project) {
      const text = given.startsWith('@') ? given : `@"${given}"`;
      const [found] = await resolveMentions(text, project.path);
      if (found) return isAbsolute(found.path) ? found.path : join(project.path, found.path);
    }
    throw new Error(`There is no file "${given}". Give an absolute path or an @mention of a project file.`);
  }

  async function footage(entry: E, call: Extract<CreativeCall, { tool: 'creative_footage' }>): Promise<Outcome> {
    const source = await sourceFile(entry, call.file);
    if (!existsSync(source)) throw new Error(`There is no file at ${source}.`);
    await requireTools();
    const found = await tools.look(source, {
      count: call.count ?? FOOTAGE_COUNT,
      ...(call.from === undefined ? {} : { from: call.from }),
      ...(call.to === undefined ? {} : { to: call.to }),
      signal: agentSignal(entry),
    });
    const from = call.from ?? 0;
    const to = Math.min(call.to ?? found.info.duration, found.info.duration);
    return {
      lines: footageText(found, basename(source), from, to),
      images: found.sheet ? [jpeg(found.sheet.data.toString('base64'))] : [],
    };
  }

  /** Tells the timeline how many frames are there, with a small copy of the newest. */
  function watchFrames(folder: string, count: number, shown: { update(done: number, frame?: string): void }): () => Promise<void> {
    let newest = '';
    let running: Promise<void> | undefined;
    const tick = async (): Promise<void> => {
      const files = (await readdir(folder).catch(() => [])).filter(name => /^\d{6}\.jpg$/.test(name)).sort();
      const last = files.at(-1);
      let frame: string | undefined;
      if (last && last !== newest) {
        newest = last;
        const small = join(folder, 'small.jpg');
        try {
          await host.writePixels(await host.readPixels(join(folder, last), MAKING_SIDE), small);
          frame = `data:image/jpeg;base64,${await readFile(small, 'base64')}`;
        } catch { /* the next frame will do */ }
      }
      shown.update(files.length / count, frame);
    };
    const timer = setInterval(() => { running ??= tick().finally(() => { running = undefined; }); }, WATCH_MS);
    return async () => {
      clearInterval(timer);
      await running;
    };
  }

  /** Renders part of the scene's animation into the clip of that name. */
  async function renderSpan(entry: E, call: Extract<CreativeCall, { tool: 'creative_render' }>): Promise<Outcome> {
    const { record } = entry;
    const format = record.format;
    const fps = format.fps!;
    const first = call.first ?? 1 + Math.round(call.from! * fps);
    const last = call.last ?? Math.round(call.to! * fps);
    const count = last - first + 1;
    if (count < 1 || count > MAX_RENDER_FRAMES) throw new Error(`Render from 1 to ${MAX_RENDER_FRAMES} frames at once.`);
    await requireTools();
    const find = (picture: Picture) => picture.layers.find(layer => layer.name.toLowerCase() === call.layer.toLowerCase());
    const existing = find(record.picture ?? emptyPicture());
    if (existing && existing.content.type !== 'video' && existing.content.type !== 'image') {
      throw new Error(`"${existing.name}" is not a picture or video clip. Render into another one.`);
    }
    const full: LayerPlacement = { x: format.width / 2, y: format.height / 2, width: format.width, height: format.height, rotation: 0, flip: false };
    const stub: VideoContent = { type: 'video', file: '', width: format.width, height: format.height, duration: count / fps, sound: false };
    const placed = (picture: Picture, content: LayerContent) => placedTime(
      picture, content, full, format,
      { ...(call.start === undefined ? {} : { start: call.start }), ...(call.track === undefined ? {} : { track: call.track }) }, fps,
    );
    const planned = existing?.time ?? placed(record.picture ?? emptyPicture(), stub);
    const signal = agentSignal(entry);
    const session = await deps.session(entry);
    signal.throwIfAborted();
    const folder = join(deps.folder(entry), `render-${randomUUID()}`);
    const shown = making(entry, {
      name: existing?.name ?? call.layer,
      label: 'Rendering',
      time: { start: call.start ?? planned.start, length: count / fps, track: call.track ?? planned.track },
      done: 0,
    });
    const stop = (): void => { void deps.closeSession(entry); };
    signal.addEventListener('abort', stop, { once: true });
    try {
      await mkdir(folder, { recursive: true });
      const samples = call.samples ?? (call.draft ? DRAFT_SAMPLES : undefined);
      const unwatch = watchFrames(folder, count, shown);
      try {
        await deps.command(entry, session, {
          op: 'frames', folder, first, count, scale: call.draft ? 0.5 : 1, ...(samples ? { samples } : {}),
        }, RENDER_TIMEOUT_MS + count * FRAME_TIMEOUT_MS);
      } finally {
        await unwatch();
      }
      signal.throwIfAborted();
      deps.setNow(entry, 'Putting the rendered frames together');
      await mkdir(mediaFolder(entry), { recursive: true });
      const content = await tools.importFrames(folder, fps, mediaFolder(entry), { signal });
      for (;;) {
        const seen = record.picture ?? emptyPicture();
        const old = find(seen);
        const changes: PictureChange[] = [];
        const id = old?.id ?? randomUUID();
        const notes: string[] = [];
        if (!old) {
          changes.push({ do: 'add', layer: { ...newLayer(id, call.layer, content, full), time: placed(seen, content) } });
        } else {
          changes.push({ do: 'content', layer: id, content });
          if (old.time && old.yours.time === undefined) {
            changes.push({
              do: 'set', layer: id, values: {
                time: {
                  from: 0,
                  length: content.duration / old.time.speed,
                  ...(call.start === undefined ? {} : { start: call.start }),
                  ...(call.track === undefined ? {} : { track: call.track }),
                },
              },
            });
          } else if (old.time) {
            const time = fittedTime(old.time, content, fps);
            if (Object.keys(time).length) notes.push('The user set when this clip shows, so it keeps that time.');
          }
        }
        const next = applyChanges(seen, changes, deps.agentContext(entry));
        if (entry.removed || (record.picture ?? seen) !== seen) {
          if (entry.removed) throw new Error('This creative was deleted.');
          continue;
        }
        const made = next.layers.find(layer => layer.id === id)!;
        return await deps.publish(entry, call.label, next, changes, [
          `Rendered ${count} frames into the clip "${made.name}".`,
          describeLayer(made),
          ...notes,
        ]);
      }
    } catch (error) {
      if (signal.aborted) throw new Error('The render was stopped.');
      throw error;
    } finally {
      signal.removeEventListener('abort', stop);
      shown.remove();
      await rm(folder, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** Writes the video to a folder the user picks; undefined when they cancel or stop it. */
  async function exportVideo(entry: E, name: string): Promise<string | undefined> {
    if (entry.exporting) throw new Error('This video is already being exported.');
    if (!clipsOf(entry.record.picture ?? emptyPicture()).some(clip => !clip.hidden)) throw new Error('There is no video to export yet.');
    const stop = new AbortController();
    entry.exporting = stop;
    try {
      await requireTools();
      const folder = await host.pick({ kind: 'folder', title: 'Export the video to' });
      if (!folder || entry.removed || stop.signal.aborted) return undefined;
      let stem = name;
      for (let n = 2; existsSync(join(folder, `${stem}.mp4`)); n++) stem = `${name} ${n}`;
      const signal = AbortSignal.any([stop.signal, entry.gone.signal]);
      const tell = (done?: number): void => {
        if (!entry.removed) deps.push({ type: 'creativeExporting', id: entry.record.id, ...(done === undefined ? {} : { done }) });
      };
      let sent = Date.now();
      tell(0);
      try {
        await tools.export(jobOf(entry, structuredClone(entry.record.picture!)), join(folder, `${stem}.mp4`), {
          signal,
          onProgress: done => {
            if (Date.now() - sent < PROGRESS_MS) return;
            sent = Date.now();
            tell(done);
          },
        });
      } catch (error) {
        if (signal.aborted) return undefined;
        throw error;
      } finally {
        tell();
      }
      return folder;
    } finally {
      entry.exporting = undefined;
    }
  }

  return { requireTools, making, importContent, readBack, footage, renderSpan, exportVideo, agentSignal, mediaFolder, jobOf };
}
