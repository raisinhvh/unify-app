/**
 * Everything that happens to a creative: its agent's turns and tool calls, its layers, the 3D scene if it uses one, the
 * user's edits and notes and the screen's requests. See docs/contracts/creatives.md.
 */
import { randomUUID } from 'node:crypto';
import { constants, existsSync, statSync } from 'node:fs';
import { copyFile, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join } from 'node:path';
import type { ToolpackContent, ToolpackResult } from '../toolpacks/types';
import { resolveMentions, findAssets } from './assets';
import { composeAsync, newComposeCache, type ComposeCache, type Pixels } from './compose';
import {
  agentChanges, cutoutCrop, describeLayer, describePicture, layerNamed, layersUnder, mergeKey, noteUserChanges,
  PictureHistory, recropped, softLayers, userChangesText, type AgentEdit, type EditFiles, type OpaqueBounds,
} from './edits';
import {
  applyChanges, checkedColor, EFFECTS, emptyPicture, freeName, isLayerFile, isMediaFile, MAX_TEXT, mediaFile, newLayer,
  stillFile, TIME_GROUPS,
  type ChangeContext, type ClipTime, type ImageContent, type Layer, type LayerContent, type LayerCrop, type LayerPlacement,
  type Picture, type PictureChange, type TextContent,
} from './picture';
import type { AgentWork, BlenderLauncher, CreativeMessage, CreativesApi, CreativesForAgent, CreativesHost, VideoTools } from './ports';
import { earlierNotesText, notesText, resumePrompt, SCENE_GUIDE, startPrompt, VIDEO_SCENE_GUIDE } from './processes';
import { CreativeStore, isImageName } from './store';
import { coverExtension, styleCard, StyleShelf, type Shelf, type Style } from './styles';
import { clipsOf, endFrame, firstFrame, frameAt, isSound, toFrame, trackEnd } from './timeline';
import { parseCreativeCall, type CreativeCall } from './tools';
import {
  CREATIVE_FORMATS, MAX_FORMAT_SIZE, MAX_STEPS, MIN_FORMAT_SIZE, PREVIEW_LONG_SIDE,
  type Creative, type CreativeDraft, type CreativeFormat, type CreativeNote, type CreativeNoteFile, type CreativeProject,
  type CreativeRequest, type CreativeUpload, type FrameArea, type SceneCommand, type SceneReply, type SceneSession, type SceneSubject,
  type TextValues,
} from './types';
import {
  checkedVideoFormat, flatStill, isSoundPath, videoWork, type Outcome, type VideoEntry,
} from './video';
import { fittedTime, frontTrack, placedTime, STILL_SECONDS, videoWarnings } from './videoEdits';

const IDLE_CLOSE_MS = 3 * 60_000;
const SETTLE_MS = 1200;
const RUN_TIMEOUT_MS = 5 * 60_000;
const RENDER_TIMEOUT_MS = 30 * 60_000;
const REDRAW_MS = 300;
const MAX_PICTURE_BYTES = 60_000_000;
const SMALL_SIDE = 256;
const COVER_SIDE = 480;
const MOTION_FRAMES = 10;
const MOTION_SIDE = 480;
/** Decoded layer pictures and small copies kept in memory. */
const MAX_SOURCE_BYTES = 400_000_000;
const MAX_SMALL_BYTES = 40_000_000;
const MAX_USER_CHANGES = 500;
const MAX_BRIEF = 8000;
const MAX_NOTE = 8000;
/** The same limits as the chat composer. */
const MAX_FILES = 8;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_FILES_BYTES = 20 * 1024 * 1024;
/** How long a cleared context waits for a prompt that is still on its way. */
const QUIET_MS = 15_000;
const MAX_NAME = 80;
/** More would be a list to work through instead of a suggestion. */
const MAX_OPEN_CHANGES = 5;

const CLOSED_PROBLEM = 'Unify was closed while it was working.';
const UNFINISHED_PROBLEM = 'The agent stopped before it finished.';

/** What is known about a creative only while Unify runs. */
interface Entry extends VideoEntry {
  record: Creative;
  /** Video: the clips just touched, which the next flat picture shows. */
  focus?: string[];
  /** Video: the second the last flat picture shows. */
  moment?: number;
  /** Video: the problems already listed when the agent wanted to finish. */
  warned?: string;
  /** Work on one creative happens one piece at a time. */
  chain: Promise<unknown>;
  busy: number;
  session?: SceneSession;
  /** A session died and the agent has not been told. */
  lost: boolean;
  /** The current session holds variables from scripts. */
  scripted: boolean;
  /** The agent was told how the Blender scene works. */
  guided: boolean;
  notices: string[];
  /** Goes up when work is cancelled (pause, delete, deleted chat). */
  epoch: number;
  removed: boolean;
  settle?: NodeJS.Timeout;
  idle?: NodeJS.Timeout;
  /** Prompts that have not resolved yet. */
  sending: number;
  /** Notes inside a prompt or result that is still on its way. */
  claimed: Set<string>;
  /** Notes the user wanted read at once, whose turn has not begun. Stopping before it does leaves them unread. */
  handed: CreativeNote[];
  /** Names under a note's marked area, as they were when the user marked it. */
  covered: Map<string, Promise<string[]>>;
  history: PictureHistory;
  /** What the user changed and the agent has not been told, one phrase per thing. */
  told: Map<string, string>;
  /** Goes up with every change of the picture; `framed` and `finaled` are the ones last composed. */
  version: number;
  framed: number;
  finaled: number;
  redraw?: NodeJS.Timeout;
  /** One compose at a time, because they share the cache. */
  drawing: Promise<unknown>;
  cache: ComposeCache;
  /** Text is drawn in the order the user asked for it. */
  typing: Promise<unknown>;
  adopting?: Promise<void>;
  noteDue: boolean;
  finished: boolean;
  userPaused: boolean;
  /** The agent has received the brief. */
  prompted: boolean;
  chat?: Promise<string>;
  stepsMade: number;
  /** `stepsMade` when the agent was last told to continue by itself. */
  resumedAt?: number;
}

type Request<T extends CreativeRequest['type']> = Extract<CreativeRequest, { type: T }>;
type Handlers = { [T in CreativeRequest['type']]: (message: Request<T>) => unknown };

/** An error message for a person: one short line, no stack, no file system codes. */
function plain(error: unknown): string {
  if ((error as NodeJS.ErrnoException)?.syscall) return 'A file could not be read or written.';
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n')[0].replace(/^Error: /, '').replace(/\s*[–—]\s*/g, ', ').slice(0, 300) || 'Something went wrong.';
}

const percent = (value: number): string => `${Math.round(value * 100)}%`;

function describeSubjects(subjects: SceneSubject[]): string[] {
  if (!subjects.length) return [];
  return ['Subjects:', ...subjects.map(({ name, box, backdrop }) => {
    const place = box
      ? `${percent(box.x)} to ${percent(box.x + box.width)} across, ${percent(box.y)} to ${percent(box.y + box.height)} down`
      : 'not visible';
    return `${name}${backdrop ? ' (backdrop)' : ''}: ${place}`;
  })];
}

/** Names whose box overlaps the marked area meaningfully, smallest first. */
function subjectsUnder(area: FrameArea, subjects: SceneSubject[]): string[] {
  const found: { name: string; size: number }[] = [];
  const marked = Math.max(area.width * area.height, 0.0001);
  for (const { name, box } of subjects) {
    if (!box) continue;
    const width = Math.min(box.x + box.width, area.x + Math.max(area.width, 0.01), 1) - Math.max(box.x, area.x, 0);
    const height = Math.min(box.y + box.height, area.y + Math.max(area.height, 0.01), 1) - Math.max(box.y, area.y, 0);
    const size = box.width * box.height;
    if (width > 0 && height > 0 && width * height >= 0.25 * Math.min(marked, size)) found.push({ name, size });
  }
  return found.sort((a, b) => a.size - b.size).slice(0, 5).map(item => item.name);
}

function cleanArea(area: FrameArea | undefined): FrameArea | undefined {
  if (!area || ![area.x, area.y, area.width, area.height].every(Number.isFinite)) return undefined;
  const unit = (value: number): number => Math.min(1, Math.max(0, value));
  const x = unit(area.x);
  const y = unit(area.y);
  return { x, y, width: unit(area.x + area.width) - x, height: unit(area.y + area.height) - y };
}

function nameFrom(brief: string): string {
  const words = brief
    .replace(/@(?:"([^"]+)"|(\S+))/g, (_, quoted: string | undefined, bare: string | undefined) =>
      (quoted ?? bare ?? '').split(/[\\/]/).pop()!.replace(/\.[a-z0-9]{2,5}\b/i, ''))
    .split(/\s+/).filter(Boolean).slice(0, 5).join(' ')
    .slice(0, 40).replace(/[\s.,;:!?]+$/, '');
  return words ? words[0].toUpperCase() + words.slice(1) : 'Creative';
}

function safeFileName(name: string): string {
  const clean = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').slice(0, MAX_NAME).replace(/[. ]+$/, '').trim();
  return !clean || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean) ? 'Creative' : clean;
}

function checkedFormat(format: CreativeFormat | undefined): CreativeFormat {
  const preset = CREATIVE_FORMATS.find(item => item.id === format?.id);
  if (preset) return { ...preset };
  const fits = (size: number): boolean => Number.isInteger(size) && size % 2 === 0 && size >= MIN_FORMAT_SIZE && size <= MAX_FORMAT_SIZE;
  if (format?.id !== 'custom' || !fits(format.width) || !fits(format.height)) {
    throw new Error(`Use even sizes from ${MIN_FORMAT_SIZE} to ${MAX_FORMAT_SIZE} pixels.`);
  }
  return { id: 'custom', label: `Custom ${format.width} x ${format.height}`, width: format.width, height: format.height };
}

function checkedProject(project: CreativeProject | undefined): CreativeProject | undefined {
  if (!project) return undefined;
  let folder = false;
  try { folder = isAbsolute(project.path) && statSync(project.path).isDirectory(); }
  catch { /* reported below */ }
  if (!folder) throw new Error('The project folder could not be found.');
  return { name: String(project.name ?? ''), path: project.path };
}

/** A file someone wants in a layer, or a readable error. */
function checkedPicture(file: string): string {
  if (!isAbsolute(file)) throw new Error('"file" must be an absolute path.');
  const info = statSync(file, { throwIfNoEntry: false });
  if (!info?.isFile()) throw new Error(`There is no file at ${file}.`);
  if (info.size > MAX_PICTURE_BYTES) throw new Error(`The picture is too large. Use a file under ${MAX_PICTURE_BYTES / 1_000_000} MB.`);
  return file;
}

const hasLayers = (record: Creative): boolean => Boolean(record.picture?.layers.length);

const showsSomething = (record: Creative): boolean => Boolean(record.picture?.layers.some(layer => !layer.hidden && layer.opacity > 0));

/** The share of a picture that is not transparent. */
function opaqueBounds({ width, height, data }: Pixels): OpaqueBounds {
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] <= 8) continue;
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = y + 1;
    }
  }
  return { left: left / width, top: top / height, right: right / width, bottom: bottom / height };
}

/** Puts a saved picture back, keeping what the user set or deleted after it was saved. */
function keepUserChanges(saved: Picture, current: Picture, since: number): Picture {
  const result = structuredClone(saved);
  const restoreEffect = (target: Picture['effects'], source: Picture['effects'], key: string): void => {
    const effect = source.find(item => `effect:${item.id}` === key);
    if (!effect) return;
    const index = target.findIndex(item => item.id === effect.id);
    if (index < 0) target.push(structuredClone(effect));
    else target[index] = structuredClone(effect);
  };
  for (const [index, layer] of current.layers.entries()) {
    const keys = Object.keys(layer.yours).filter(key => layer.yours[key] > since);
    if (!keys.length) continue;
    const old = result.layers.find(item => item.id === layer.id);
    if (!old) {
      result.layers.splice(Math.min(index, result.layers.length), 0, structuredClone(layer));
      continue;
    }
    for (const key of keys) {
      if (key === 'order') {
        result.layers.splice(result.layers.indexOf(old), 1);
        result.layers.splice(Math.min(index, result.layers.length), 0, old);
      } else if (key.startsWith('effect:')) restoreEffect(old.effects, layer.effects, key);
      else if (key === 'time' || key === 'sound' || key === 'motion') {
        if (old.time && layer.time) {
          for (const field of TIME_GROUPS[key]) Object.assign(old.time, { [field]: structuredClone(layer.time[field as keyof ClipTime]) });
        }
      }
      else Object.assign(old, { [key]: structuredClone(layer[key as keyof Layer]) });
      old.yours[key] = layer.yours[key];
    }
  }
  for (const [key, at] of Object.entries(current.yours)) {
    if (at <= since) continue;
    restoreEffect(result.effects, current.effects, key);
    result.yours[key] = at;
  }
  result.deleted = structuredClone(current.deleted);
  const gone = new Set(current.deleted.filter(item => item.at > since).map(item => item.name.toLowerCase()));
  const isGone = (effect: Picture['effects'][number], on: string): boolean => gone.has(`${EFFECTS[effect.type].label} on ${on}`.toLowerCase());
  result.layers = result.layers.filter(layer => !gone.has(layer.name.toLowerCase()));
  for (const layer of result.layers) layer.effects = layer.effects.filter(effect => !isGone(effect, layer.name));
  result.effects = result.effects.filter(effect => !isGone(effect, 'the whole picture'));
  return result;
}

/** The changes that turn one picture into another, for the screen to act out. */
const replaceChanges = (before: Picture, after: Picture): PictureChange[] => [
  ...before.layers.map((layer): PictureChange => ({ do: 'remove', layer: layer.id })),
  ...before.effects.map((effect): PictureChange => ({ do: 'removeEffect', effect: effect.id })),
  ...after.layers.map((layer): PictureChange => ({ do: 'add', layer: structuredClone(layer) })),
  ...after.effects.map((effect): PictureChange => ({ do: 'effect', effect: structuredClone(effect) })),
];

const fullFrame = ({ width, height }: CreativeFormat): LayerPlacement => ({ x: width / 2, y: height / 2, width, height, rotation: 0, flip: false });

/** Width and height from a PNG's header. */
async function pngSize(file: string): Promise<{ width: number; height: number }> {
  const handle = await open(file, 'r').catch(() => { throw new Error('The 3D scene did not write the picture.'); });
  try {
    const header = Buffer.alloc(24);
    const { bytesRead } = await handle.read(header, 0, 24, 0);
    if (bytesRead < 24 || header.toString('latin1', 1, 4) !== 'PNG') throw new Error('The 3D scene did not write a usable picture.');
    return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
  } finally {
    await handle.close();
  }
}

export function createCreatives(options: {
  root: string;
  host: CreativesHost;
  blender: BlenderLauncher;
  video: VideoTools;
  /** See CreativesState.mediaBase. */
  mediaBase: string;
  idleCloseMs?: number;
  settleMs?: number;
  now?(): number;
}): CreativesApi {
  const { host, blender } = options;
  const idleCloseMs = options.idleCloseMs ?? IDLE_CLOSE_MS;
  const settleMs = options.settleMs ?? SETTLE_MS;
  const store = new CreativeStore(options.root, line => host.log(line));
  const entries = new Map<string, Entry>();
  const shelf = new StyleShelf(join(options.root, 'styles'), file => host.readPixels(file, 64), line => host.log(line));
  /** As last read from disk. */
  let styles: Style[] = [];
  let broken: Shelf['broken'] = [];
  /** Style changes being written right now. */
  const answering = new Set<string>();
  let opened = false;
  /** The saved creatives are read. What changes before that is no news. */
  let loaded = false;
  let disposed = false;
  let renderTail: Promise<unknown> = Promise.resolve();
  let renders = 0;
  let last = 0;
  const sources = new Map<string, Pixels>();
  let sourceBytes = 0;
  const bounds = new WeakMap<Pixels, OpaqueBounds>();
  const smallCopies = new Map<string, string>();
  let smallBytes = 0;

  /** Never repeats, so "finished after the last change" is a plain comparison. */
  const now = (): number => last = Math.max(options.now?.() ?? Date.now(), last + 1);

  const isVideo = (entry: Entry): boolean => entry.record.kind === 'video';
  const films = videoWork<Entry>({
    host,
    tools: options.video,
    folder: entry => store.folder(entry.record.id),
    push: message => push(message),
    importPicture: (entry, from) => importLayer(entry, checkedPicture(from), importSide(entry.record.format)),
    session: async entry => {
      const session = await ensureSession(entry);
      if (!hasScene(entry)) await saveScene(entry, session);
      return session;
    },
    closeSession: entry => closeSession(entry),
    command: (entry, session, message, timeoutMs) => command(entry, session, message, timeoutMs),
    setNow: (entry, text) => setNow(entry, text),
    agentContext: entry => agentContext(entry, false),
    publish: (entry, label, next, changes, lines) => publish(entry, label, next, changes, lines),
  });

  /* Records ------------------------------------------------------------------------------------------------ */

  function newEntry(record: Creative): Entry {
    const entry: Entry = {
      record, chain: Promise.resolve(), busy: 0, lost: false, scripted: false, guided: false, notices: [], epoch: 0, removed: false,
      sending: 0, claimed: new Set(), handed: [], covered: new Map(), noteDue: false, finished: false, userPaused: false,
      history: new PictureHistory(), told: new Map(), version: 0, framed: 0, finaled: 0, drawing: Promise.resolve(),
      cache: newComposeCache(), typing: Promise.resolve(),
      making: new Map(), turn: new AbortController(), gone: new AbortController(),
      prompted: Boolean(record.chatId) && record.steps.length > 0 && !record.cleared, stepsMade: record.steps.length,
    };
    entries.set(record.id, entry);
    return entry;
  }

  function push(message: Parameters<CreativesHost['push']>[0]): void {
    if (!opened || disposed) return;
    try { host.push(message); }
    catch (error) { host.log(`Creatives could not update the screen: ${plain(error)}`); }
  }

  /** Every change goes through here. A deleted creative is never written or shown again. */
  function changed(entry: Entry): void {
    if (entry.removed) return;
    entry.record.updatedAt = now();
    reportWork(entry);
    store.save(entry.record).catch(error => host.log(`Could not save a creative: ${(error as Error).message}`));
    push({ type: 'creativeChanged', creative: structuredClone(entry.record) });
    armIdle(entry);
  }

  /** What the agent of another chat started is shown in that chat, and its end is told there. */
  function reportWork(entry: Entry): void {
    const { startedBy } = entry.record;
    if (!startedBy || !loaded || disposed) return;
    try {
      if (host.agentWorkChanged?.(workOf(entry))) delete startedBy.awaiting;
    } catch (error) {
      host.log(`Could not update the chat that started a creative: ${plain(error)}`);
    }
  }

  const workOf = ({ record }: Entry): AgentWork => ({ creative: record, folder: store.folder(record.id) });

  function setStatus(entry: Entry, status: Creative['status'], problem?: string): void {
    const { record } = entry;
    record.status = status;
    if (problem) record.problem = problem;
    else delete record.problem;
    if (status !== 'working' && status !== 'starting') delete record.now;
    changed(entry);
  }

  function setNow(entry: Entry, text: string | undefined): void {
    if (text) entry.record.now = text;
    else delete entry.record.now;
    changed(entry);
  }

  function find(id: string): Entry {
    const entry = entries.get(id);
    if (!entry) throw new Error('This creative no longer exists.');
    return entry;
  }

  const byChat = (chatId: string): Entry | undefined =>
    chatId ? [...entries.values()].find(entry => entry.record.chatId === chatId) : undefined;

  /* Blender ------------------------------------------------------------------------------------------------ */

  const pathIn = (entry: Entry, file: string): string => join(store.folder(entry.record.id), file);
  const scenePath = (entry: Entry): string => pathIn(entry, 'scene.blend');
  const hasScene = (entry: Entry): boolean => existsSync(scenePath(entry));

  function exclusive<T>(entry: Entry, work: () => Promise<T>): Promise<T> {
    entry.busy++;
    clearTimeout(entry.idle);
    entry.idle = undefined;
    const result = entry.chain.then(() => {
      assertPresent(entry);
      return work();
    });
    entry.chain = result.catch(() => {}).finally(() => {
      entry.busy--;
      armIdle(entry);
    });
    return result;
  }

  function assertPresent(entry: Entry): void {
    if (entry.removed) throw new Error('This creative was deleted.');
    if (disposed) throw new Error('Unify is closing.');
  }

  async function closeSession(entry: Entry): Promise<void> {
    const session = entry.session;
    if (!session) return;
    entry.session = undefined;
    if (!session.alive) entry.lost = true;
    await session.close().catch(error => host.log(`Blender did not close cleanly: ${plain(error)}`));
  }

  function armIdle(entry: Entry): void {
    const { status } = entry.record;
    if (status === 'working' || status === 'starting' || !entry.session || entry.busy || entry.removed || disposed) {
      clearTimeout(entry.idle);
      entry.idle = undefined;
      return;
    }
    if (entry.idle) return;
    entry.idle = setTimeout(() => {
      entry.idle = undefined;
      exclusive(entry, () => closeSession(entry)).catch(() => {});
    }, idleCloseMs);
    entry.idle.unref?.();
  }

  /** The scene's Blender, started on first use. Only called inside `exclusive`, so there is never a second one starting. */
  async function ensureSession(entry: Entry): Promise<SceneSession> {
    const session = entry.session?.alive ? entry.session : await openSession(entry);
    if (!entry.guided) entry.notices.push(isVideo(entry) ? VIDEO_SCENE_GUIDE : SCENE_GUIDE);
    entry.guided = true;
    return session;
  }

  async function openSession(entry: Entry): Promise<SceneSession> {
    await closeSession(entry);
    const folder = store.folder(entry.record.id);
    await mkdir(folder, { recursive: true });
    const session = await blender.start(folder);
    entry.session = session;
    try {
      assertPresent(entry);
      const blend = scenePath(entry);
      await command(entry, session, { op: 'open', ...(existsSync(blend) ? { blend } : {}), ...sceneSize(entry) });
      assertPresent(entry);
    } catch (error) {
      entry.session = undefined;
      await session.close().catch(() => {});
      throw error;
    }
    if (entry.lost) entry.notices.push('Blender had stopped and was restarted from the last saved scene. The last unsaved change was lost.');
    else if (entry.scripted) entry.notices.push('Blender was restarted, so variables from earlier scripts are gone.');
    entry.lost = false;
    entry.scripted = false;
    return session;
  }

  /** What an `open` command says about the format. */
  function sceneSize({ record }: Entry): { width: number; height: number; fps?: number } {
    const { width, height, fps } = record.format;
    return { width, height, ...(fps ? { fps } : {}) };
  }

  /** Sends a command that has to succeed. */
  async function command(entry: Entry, session: SceneSession, message: SceneCommand, timeoutMs?: number): Promise<SceneReply> {
    const reply = await session.send(message, timeoutMs);
    applyScene(entry, reply);
    if (!reply.ok) throw new Error(reply.error || 'The 3D scene could not do that.');
    return reply;
  }

  function applyScene(entry: Entry, reply: SceneReply): void {
    if (reply.subjects) entry.record.subjects = reply.subjects;
    if (reply.checks) entry.record.checks = reply.checks;
  }

  async function saveScene(entry: Entry, session: SceneSession): Promise<void> {
    await command(entry, session, { op: 'save', blend: scenePath(entry) });
    entry.record.scene = true;
  }

  /** Deletes a frame nothing shows any more. */
  function dropFrame(entry: Entry, frame: string | undefined): void {
    const { record } = entry;
    if (!frame || !frame.startsWith('frames/') || record.frame === frame || record.sceneShot?.frame === frame) return;
    if (record.steps.some(step => step.frame === frame) || record.milestones.some(item => item.frame === frame)) return;
    rm(pathIn(entry, frame), { force: true }).catch(() => {});
  }

  /** Writes a new frame file; the caller decides what shows it. */
  async function writeFrame(entry: Entry, write: (file: string) => Promise<unknown>): Promise<{ frame: string; data: string }> {
    const frame = `frames/${randomUUID()}.jpg`;
    const file = pathIn(entry, frame);
    await mkdir(pathIn(entry, 'frames'), { recursive: true });
    await write(file);
    return { frame, data: await readFile(file, 'base64') };
  }

  /** A new look at the 3D scene from the camera. It is also the frame while the picture has no layer. */
  async function takeShot(entry: Entry, session: SceneSession, touched: string[]): Promise<{ frame: string; data: string }> {
    const shot = await writeFrame(entry, file => command(entry, session, { op: 'capture', file, view: 'camera', longSide: PREVIEW_LONG_SIDE }));
    const { record } = entry;
    const previous = record.sceneShot?.frame;
    const frame = record.frame;
    record.sceneShot = { frame: shot.frame, at: now(), changed: touched };
    if (!hasLayers(record)) record.frame = shot.frame;
    record.revision++;
    dropFrame(entry, previous);
    dropFrame(entry, frame);
    return shot;
  }

  /** The size of a picture in the format's shape, no larger than it has to be. */
  function previewSize({ width, height }: CreativeFormat, longSide = PREVIEW_LONG_SIDE): { width: number; height: number } {
    const scale = Math.min(1, longSide / Math.max(width, height));
    return { width: Math.round(width * scale), height: Math.round(height * scale) };
  }

  /** The pixels of a layer file. The files never change, so they are kept while there is room. */
  async function source(path: string): Promise<Pixels | undefined> {
    const kept = sources.get(path);
    if (kept) {
      sources.delete(path);
      sources.set(path, kept);
      return kept;
    }
    let pixels: Pixels;
    try { pixels = await host.readPixels(path); }
    catch (error) {
      host.log(`Could not read a layer: ${plain(error)}`);
      return undefined;
    }
    if (!sources.has(path)) sourceBytes += pixels.data.length;
    sources.set(path, pixels);
    for (const [key, item] of sources) {
      if (sourceBytes <= MAX_SOURCE_BYTES || key === path) break;
      sources.delete(key);
      sourceBytes -= item.data.length;
    }
    return pixels;
  }

  /** The part of a layer file that is not transparent. */
  async function opaqueOf(entry: Entry, file: string): Promise<OpaqueBounds | undefined> {
    const pixels = await source(pathIn(entry, file));
    if (!pixels) return undefined;
    if (!bounds.has(pixels)) bounds.set(pixels, opaqueBounds(pixels));
    return bounds.get(pixels);
  }

  async function composePicture(entry: Entry, picture: Picture, size: { width: number; height: number }, cache?: ComposeCache): Promise<Pixels> {
    const decoded = new Map<string, Pixels>();
    for (const layer of picture.layers) {
      const file = stillFile(layer.content);
      if (layer.hidden || !file) continue;
      const pixels = await source(pathIn(entry, file));
      if (pixels) decoded.set(file, pixels);
    }
    const pixels = await composeAsync(
      { picture, format: entry.record.format, ...size, source: file => decoded.get(file), ...(cache ? { cache } : {}) },
      () => new Promise(done => setImmediate(done)),
      () => entry.removed,
    );
    if (!pixels) throw new Error('This creative was deleted.');
    return pixels;
  }

  function draw<T>(entry: Entry, work: () => Promise<T>): Promise<T> {
    const result = entry.drawing.then(work);
    entry.drawing = result.catch(() => {});
    return result;
  }

  /** Brings `frame` up to date with the layers. Each compose reads the picture when it starts, so none overwrites a newer one. */
  const composeFrame = (entry: Entry): Promise<void> => draw(entry, async () => {
    const { record } = entry;
    const { picture } = record;
    const version = entry.version;
    if (!picture || entry.removed || entry.framed === version) return;
    // An empty picture that never showed anything leaves the scene shot in place.
    if (!picture.layers.length && (!record.frame || record.frame === record.sceneShot?.frame)) return;
    let pixels: Pixels;
    if (isVideo(entry)) {
      const still = await flatStill(options.video, films.jobOf(entry, picture), entry.focus ?? [], PREVIEW_LONG_SIDE, entry.gone.signal);
      entry.moment = still.moment;
      pixels = still.pixels;
    } else pixels = await composePicture(entry, picture, previewSize(record.format), entry.cache);
    const shot = await writeFrame(entry, file => host.writePixels(pixels, file));
    const previous = record.frame;
    record.frame = shot.frame;
    record.revision++;
    entry.framed = version;
    dropFrame(entry, previous);
  });

  /** final.png at the format size, from the layers as they are. */
  const composeFinal = (entry: Entry): Promise<void> => draw(entry, async () => {
    const { record } = entry;
    const { picture, format } = record;
    const version = entry.version;
    if (!picture || entry.removed || isVideo(entry)) return;
    const { width, height } = format;
    const pixels = await composePicture(entry, picture, { width, height });
    const temporary = pathIn(entry, `final-${randomUUID()}.png`);
    try {
      await host.writePixels(pixels, temporary);
      await rename(temporary, pathIn(entry, 'final.png'));
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
    record.final = { file: 'final.png', at: now(), width, height };
    entry.finaled = version;
  });

  /** After a change of the picture: the flat copies follow once the changes pause. */
  function redrawSoon(entry: Entry): void {
    clearTimeout(entry.redraw);
    entry.redraw = setTimeout(() => void redraw(entry), REDRAW_MS);
  }

  async function redraw(entry: Entry): Promise<void> {
    clearTimeout(entry.redraw);
    entry.redraw = undefined;
    const stale = (): boolean => entry.framed !== entry.version || Boolean(entry.record.final && entry.finaled !== entry.version);
    if (entry.removed || !stale()) return;
    try {
      await composeFrame(entry);
      if (entry.record.final && entry.finaled !== entry.version) await composeFinal(entry);
      changed(entry);
    } catch (error) {
      if (!entry.removed) host.log(`Could not draw a picture: ${plain(error)}`);
    }
  }

  /* Layers ------------------------------------------------------------------------------------------------- */

  function historyFlags(entry: Entry): void {
    entry.record.canUndo = entry.history.canUndo;
    entry.record.canRedo = entry.history.canRedo;
  }

  /** Every new picture goes through here, so undo and the agent's notice cover everything. */
  function commit(entry: Entry, next: Picture, by: 'user' | 'agent', key?: string): void {
    const before = entry.record.picture ?? emptyPicture();
    entry.history.record(before, now(), key);
    if (by === 'user') noteUserChanges(entry.told, before, next);
    entry.record.picture = next;
    entry.version++;
    historyFlags(entry);
  }

  async function importLayer(entry: Entry, from: string, longSide: number): Promise<ImageContent> {
    const file = `layers/${randomUUID()}.png`;
    await mkdir(pathIn(entry, 'layers'), { recursive: true });
    const size = await host.importPicture(from, pathIn(entry, file), longSide);
    return { type: 'image', file, ...size };
  }

  const importSide = ({ width, height }: CreativeFormat): number => Math.min(MAX_FORMAT_SIZE, 2 * Math.max(width, height));

  /** Defaults for what is not said, then the words drawn to a new layer file. */
  async function drawLayer(entry: Entry, values: TextValues): Promise<TextContent> {
    const text = String(values.text ?? '').slice(0, MAX_TEXT);
    if (!text.trim()) throw new Error('Write the text first.');
    const size = Number(values.size ?? Math.round(entry.record.format.height * 0.12));
    if (!Number.isFinite(size) || size < 4 || size > 2000) throw new Error('The text size must be from 4 to 2000.');
    const words = {
      text,
      font: String(values.font ?? '').trim().slice(0, 80) || 'Arial',
      bold: values.bold !== false,
      size,
      color: checkedColor(values.color ?? '#ffffff'),
    };
    const file = `layers/${randomUUID()}.png`;
    await mkdir(pathIn(entry, 'layers'), { recursive: true });
    const drawn = await host.drawText(words, pathIn(entry, file));
    return { type: 'text', ...words, file, ...drawn };
  }

  /** A creative from before there were layers gets its picture as one layer. */
  function adopt(entry: Entry): Promise<void> {
    const { record } = entry;
    if (record.picture || isVideo(entry)) return Promise.resolve();
    const from = record.final && existsSync(pathIn(entry, record.final.file))
      ? record.final.file
      : record.frame && !record.sceneShot ? record.frame : undefined;
    if (!from || !existsSync(pathIn(entry, from))) return Promise.resolve();
    return entry.adopting ??= (async () => {
      const content = await importLayer(entry, pathIn(entry, from), Math.max(record.format.width, record.format.height));
      if (record.picture || entry.removed) return;
      record.picture = { ...emptyPicture(), layers: [newLayer(randomUUID(), 'Picture', content, fullFrame(record.format))] };
      changed(entry);
    })().finally(() => { entry.adopting = undefined; });
  }

  /* The user's edits -------------------------------------------------------------------------------------- */

  function userChanged(entry: Entry, next: Picture, key?: string): void {
    commit(entry, next, 'user', key);
    changed(entry);
    redrawSoon(entry);
  }

  /** What the user added counts as theirs, so the agent cannot quietly remove it. */
  function claimLayers(picture: Picture, ids: string[], context: ChangeContext): Picture {
    const claims = picture.layers.filter(layer => ids.includes(layer.id))
      .map((layer): PictureChange => ({ do: 'content', layer: layer.id, content: layer.content }));
    return applyChanges(picture, claims, context);
  }

  async function userEdit(id: string, changes: PictureChange[]): Promise<void> {
    const entry = find(id);
    if (!Array.isArray(changes) || !changes.length || changes.length > MAX_USER_CHANGES) throw new Error('That change cannot be made.');
    await adopt(entry);
    assertPresent(entry);
    const added: string[] = [];
    for (const change of changes) {
      if (change.do === 'add') added.push(change.layer?.id);
      if (change.do === 'duplicate') added.push(change.id);
      const content = change.do === 'add' ? change.layer?.content : change.do === 'content' ? change.content : undefined;
      if (!content || content.type === 'fill') continue;
      const media = isVideo(entry) ? mediaFile(content) : undefined;
      const file = media === undefined ? stillFile(content) : media;
      const ours = media === undefined ? isLayerFile(file) : isMediaFile(file);
      if (!ours || !existsSync(pathIn(entry, file!))) throw new Error('That picture is no longer there.');
    }
    const context: ChangeContext = { by: 'user', at: now() };
    const next = applyChanges(entry.record.picture ?? emptyPicture(), changes, context);
    userChanged(entry, claimLayers(next, added, context), mergeKey(changes));
  }

  async function timeTravel(id: string, direction: 'undo' | 'redo'): Promise<void> {
    const entry = find(id);
    const current = entry.record.picture;
    const next = current && entry.history[direction](current);
    if (!current || !next) return;
    noteUserChanges(entry.told, current, next);
    entry.record.picture = next;
    entry.version++;
    historyFlags(entry);
    changed(entry);
    redrawSoon(entry);
  }

  function addOnTop(entry: Entry, name: string, content: LayerContent, placement: LayerPlacement, at?: number): string {
    const picture = entry.record.picture ?? emptyPicture();
    const id = randomUUID();
    const context: ChangeContext = { by: 'user', at: now() };
    const time = isVideo(entry) ? userTime(entry, picture, content, placement, at) : undefined;
    const layer: Layer = { ...newLayer(id, freeName(picture, name), content, placement), ...(time ? { time } : {}) };
    const added = applyChanges(picture, [{ do: 'add', layer }], context);
    userChanged(entry, claimLayers(added, [id], context));
    return id;
  }

  /** Where the user's new clip goes: at `at`, in front of what shows then; without it after the last one. */
  function userTime(entry: Entry, picture: Picture, content: LayerContent, placement: LayerPlacement, at: number | undefined): ClipTime {
    const { format } = entry.record;
    const fps = format.fps!;
    const start = at === undefined || !Number.isFinite(at) ? undefined : Math.max(0, at);
    const time = placedTime(picture, content, placement, format, start === undefined ? {} : { start }, fps);
    if (start === undefined || isSound(content)) return time;
    const first = firstFrame(time, fps);
    const end = endFrame(time, fps);
    const covered = clipsOf(picture).some(clip => !isSound(clip.content) && firstFrame(clip.time, fps) < end && endFrame(clip.time, fps) > first);
    return covered ? { ...time, track: frontTrack(picture, time.start, time.length, fps) } : time;
  }

  function userLayer(entry: Entry, id: string, type: 'image' | 'text' | 'clip'): Layer {
    const layer = entry.record.picture?.layers.find(item => item.id === id);
    if (!layer) throw new Error('That layer is no longer there.');
    if (type === 'clip' ? !stillFile(layer.content) && !mediaFile(layer.content) : layer.content.type !== type) throw new Error(type === 'text' ? 'That layer is not text.' : 'That layer is not a picture.');
    return layer;
  }

  function userText(id: string, layerId: string | undefined, given: TextValues, at?: number): Promise<string> {
    const entry = find(id);
    const result = entry.typing.then(async () => {
      await adopt(entry);
      assertPresent(entry);
      const old = layerId === undefined ? undefined : userLayer(entry, layerId, 'text').content as TextContent;
      const content = await drawLayer(entry, old ? { text: old.text, font: old.font, bold: old.bold, size: old.size, color: old.color, ...given } : given ?? {});
      assertPresent(entry);
      if (layerId !== undefined) {
        userLayer(entry, layerId, 'text');
        userChanged(entry, applyChanges(entry.record.picture!, [{ do: 'content', layer: layerId, content }], { by: 'user', at: now() }));
        return layerId;
      }
      const name = content.text.split(/\s+/).filter(Boolean).slice(0, 4).join(' ').slice(0, 30);
      const { width, height } = content;
      // A title without a time starts the video.
      return addOnTop(entry, name, content, { ...fullFrame(entry.record.format), width, height }, at ?? 0);
    });
    entry.typing = result.catch(() => {});
    return result;
  }

  /** A picture, recording or sound the user picks for a video. */
  async function userClip(entry: Entry, layerId: string | undefined, at: number | undefined): Promise<string | undefined> {
    if (layerId !== undefined) userLayer(entry, layerId, 'clip');
    const picked = await host.pick({ kind: 'file', title: 'Add a clip' });
    if (!picked) return undefined;
    assertPresent(entry);
    const { format } = entry.record;
    const name = basename(picked, extname(picked)) || 'Clip';
    const picture = entry.record.picture ?? emptyPicture();
    const old = picture.layers.find(layer => layer.id === layerId);
    const sound = isSoundPath(picked);
    const start = old?.time?.start ?? at ?? trackEnd(picture, sound, 0);
    const time = { start, length: old?.time?.length ?? STILL_SECONDS, track: old?.time?.track ?? 0 };
    const imported = await films.importContent(entry, picked, { name: old?.name ?? name, time }, entry.gone.signal);
    try {
      assertPresent(entry);
      const { content } = imported;
      if (layerId !== undefined) {
        const layer = userLayer(entry, layerId, 'clip');
        const context: ChangeContext = { by: 'user', at: now() };
        const changes: PictureChange[] = [{ do: 'content', layer: layerId, content }];
        const fitted = layer.time ? fittedTime(layer.time, content, format.fps!) : {};
        if (Object.keys(fitted).length) changes.push({ do: 'set', layer: layerId, values: { time: fitted } });
        userChanged(entry, applyChanges(entry.record.picture!, changes, context));
        return layerId;
      }
      if (content.type === 'audio') return addOnTop(entry, name, content, fullFrame(format), at);
      const fit = Math.min(format.width / content.width, format.height / content.height);
      const scale = content.type === 'video' ? fit : Math.min(1, fit);
      return addOnTop(entry, name, content, { ...fullFrame(format), width: content.width * scale, height: content.height * scale }, at);
    } finally {
      imported.done();
    }
  }

  async function userImage(id: string, layerId: string | undefined, at?: number): Promise<string | undefined> {
    const entry = find(id);
    if (isVideo(entry)) return userClip(entry, layerId, at);
    await adopt(entry);
    if (layerId !== undefined) userLayer(entry, layerId, 'image');
    const picked = await host.pick({ kind: 'file', title: 'Add a picture' });
    if (!picked) return undefined;
    assertPresent(entry);
    const { format } = entry.record;
    const content = await importLayer(entry, checkedPicture(picked), importSide(format));
    assertPresent(entry);
    if (layerId !== undefined) {
      userLayer(entry, layerId, 'image');
      userChanged(entry, applyChanges(entry.record.picture!, [{ do: 'content', layer: layerId, content }], { by: 'user', at: now() }));
      return layerId;
    }
    const scale = Math.min(1, format.width / content.width, format.height / content.height);
    const name = basename(picked, extname(picked)) || 'Picture';
    return addOnTop(entry, name, content, { ...fullFrame(format), width: content.width * scale, height: content.height * scale });
  }

  /** A stored picture for the screen, made smaller when it asks for that. */
  async function image(id: string, file: string, longSide: number | undefined): Promise<string> {
    const entry = find(id);
    if (!longSide || !Number.isFinite(longSide)) return store.image(entry.record.id, file);
    if (!isImageName(file)) throw new Error('There is no such picture.');
    const path = pathIn(entry, file);
    const info = await stat(path).catch(() => { throw new Error('That picture is no longer there.'); });
    const side = Math.min(MAX_FORMAT_SIZE, Math.max(16, Math.round(longSide)));
    const key = `${path}|${side}|${info.mtimeMs}|${info.size}`;
    const kept = smallCopies.get(key);
    if (kept) return kept;
    const extension = file.endsWith('.png') ? 'png' : 'jpg';
    const temporary = pathIn(entry, `small-${randomUUID()}.${extension}`);
    try {
      await host.writePixels(await host.readPixels(path, side), temporary);
      const data = `data:image/${extension === 'png' ? 'png' : 'jpeg'};base64,${await readFile(temporary, 'base64')}`;
      smallCopies.set(key, data);
      smallBytes += data.length;
      for (const [old, value] of smallCopies) {
        if (smallBytes <= MAX_SMALL_BYTES) break;
        smallCopies.delete(old);
        smallBytes -= value.length;
      }
      return data;
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  /** A view of the scene that is not kept. */
  async function glance(
    entry: Entry, session: SceneSession, view: Extract<SceneCommand, { op: 'capture' }>['view'], longSide: number, subject?: string,
    frame?: number,
  ): Promise<string> {
    const file = pathIn(entry, `look-${randomUUID()}.jpg`);
    const subjects = entry.record.subjects;
    const checks = entry.record.checks;
    try {
      await command(entry, session, {
        op: 'capture', file, view, longSide, ...(subject ? { subject } : {}), ...(frame === undefined ? {} : { frame }),
      });
      return await readFile(file, 'base64');
    } finally {
      // Looking from another side must not change what the screen says about the camera's view.
      entry.record.subjects = subjects;
      entry.record.checks = checks;
      await rm(file, { force: true }).catch(() => {});
    }
  }

  function addStep(entry: Entry, label: string, frame: string | undefined, failed: boolean, scene = false): void {
    const { record } = entry;
    record.steps.push({
      id: randomUUID(),
      label,
      at: now(),
      ...(frame ? { frame } : {}),
      ...(failed ? { failed: true } : {}),
      ...(entry.noteDue ? { fromNote: true } : {}),
      ...(scene && frame ? { scene: true } : {}),
      ...(!scene && frame && isVideo(entry) && entry.moment !== undefined ? { moment: entry.moment } : {}),
    });
    entry.noteDue = false;
    entry.stepsMade++;
    entry.finished = false;
    while (record.steps.length > MAX_STEPS) dropFrame(entry, record.steps.shift()!.frame);
  }

  function sceneReport(entry: Entry): string[] {
    const warnings = entry.record.checks.filter(check => check.level === 'warn').map(check => `Warning: ${check.text}`);
    return [...describeSubjects(entry.record.subjects), ...warnings];
  }

  const jpeg = (data: string) => ({ data, mimeType: 'image/jpeg' as const });

  /* Tools -------------------------------------------------------------------------------------------------- */

  /** What the agent just did to the layers: shown to the screen first, then drawn and listed as a step. */
  async function publish(entry: Entry, label: string, next: Picture, changes: PictureChange[], lines: string[]): Promise<Outcome> {
    const { record } = entry;
    commit(entry, next, 'agent');
    push({ type: 'creativeEdited', id: record.id, label, changes: structuredClone(changes) });
    changed(entry);
    const images: Outcome['images'] = [];
    let drawn = false;
    entry.focus = changes.flatMap(change => change.do === 'add' ? [change.layer.id] : 'layer' in change && change.layer ? [change.layer] : []);
    try {
      await composeFrame(entry);
      drawn = true;
    } catch (error) {
      lines.push(`The picture could not be drawn: ${plain(error)}`);
    } finally {
      entry.focus = undefined;
    }
    addStep(entry, label, drawn ? record.frame : undefined, !drawn);
    changed(entry);
    redrawSoon(entry);
    if (drawn && record.frame) images.push(jpeg(await readFile(pathIn(entry, record.frame), 'base64')));
    return { lines, images, isError: !drawn };
  }

  function agentContext(entry: Entry, replaceYours: boolean): ChangeContext {
    const delivered = entry.record.notes.filter(note => note.delivered).map(note => note.at);
    return { by: 'agent', at: now(), ...(delivered.length ? { noteAt: Math.max(...delivered) } : {}), replaceYours };
  }

  async function edit(entry: Entry, { label, edits, replaceYours }: Extract<CreativeCall, { tool: 'creative_edit' }>): Promise<Outcome> {
    await adopt(entry);
    setNow(entry, label);
    const { record } = entry;
    // Kept, so building again after a user edit does not import or draw twice.
    const made = new Map<string, Promise<LayerContent>>();
    const once = <T extends LayerContent>(key: string, make: () => Promise<T>): Promise<T> => {
      if (!made.has(key)) made.set(key, make());
      return made.get(key) as Promise<T>;
    };
    const files: EditFiles = {
      image: from => once(`image:${from}`, () => importLayer(entry, checkedPicture(from), importSide(record.format))),
      text: values => once(`text:${JSON.stringify(values)}`, () => drawLayer(entry, values)),
    };
    const imported: (() => void)[] = [];
    if (isVideo(entry)) {
      files.media = from => once(`media:${from}`, async () => {
        const found = await films.importContent(entry, from, plannedPlace(entry, edits, from), films.agentSignal(entry));
        imported.push(found.done);
        return found.content;
      });
    }
    try {
      for (;;) {
        const seen = record.picture;
        const context = agentContext(entry, replaceYours);
        const built = await agentChanges(seen ?? emptyPicture(), edits, record.format, context, files, record.format.fps);
        assertPresent(entry);
        // The user edited meanwhile: their change must be in what this is applied to.
        if (record.picture !== seen) continue;
        const touched = built.picture.layers.filter(layer => built.touched.includes(layer.id));
        return await publish(entry, label, built.picture, built.changes, [
          `Done: ${label}`,
          ...touched.map(describeLayer),
          ...softLayers(built.picture, built.touched),
        ]);
      }
    } finally {
      for (const done of imported) done();
    }
  }

  /** Where the timeline can show a recording while it is brought in: about where the edit will put it. */
  function plannedPlace(entry: Entry, edits: AgentEdit[], from: string): { name: string; time: Pick<ClipTime, 'start' | 'length' | 'track'> } {
    const edit = edits.find(item => (item.do === 'add' || item.do === 'change') && item.file === from);
    const picture = entry.record.picture ?? emptyPicture();
    const name = edit?.do === 'add' ? edit.name : edit?.do === 'change' ? edit.layer : basename(from, extname(from));
    const old = edit?.do === 'change' ? picture.layers.find(layer => layer.name.toLowerCase() === name.toLowerCase())?.time : undefined;
    const given = edit?.do === 'add' || edit?.do === 'change' ? edit.time : undefined;
    const track = given?.track ?? old?.track ?? 0;
    return {
      name,
      time: {
        start: given?.start ?? old?.start ?? trackEnd(picture, isSoundPath(from), track),
        length: given?.length ?? old?.length ?? STILL_SECONDS,
        track,
      },
    };
  }

  /** The layers as text and as a picture. */
  async function readBack(entry: Entry, call: Extract<CreativeCall, { tool: 'creative_picture' }>): Promise<Outcome> {
    if (isVideo(entry)) return films.readBack(entry, call);
    const { layer: name, small } = call;
    await adopt(entry);
    const { record } = entry;
    const picture = record.picture ?? emptyPicture();
    const only = name === undefined ? undefined : layerNamed(picture, name);
    const lines = only ? [describeLayer(only)] : describePicture(picture, record.format);
    if (!picture.layers.length) return { lines };
    const shown: Picture = only ? { ...emptyPicture(), layers: [{ ...only, hidden: false, blend: 'normal' }] } : picture;
    const size = previewSize(record.format, small ? SMALL_SIDE : PREVIEW_LONG_SIDE);
    const pixels = await draw(entry, () => composePicture(entry, shown, size));
    if (only) {
      // Grey behind it shows where the layer is see-through.
      const { data } = pixels;
      for (let at = 0; at < data.length; at += 4) {
        const alpha = data[at + 3] / 255;
        for (let channel = 0; channel < 3; channel++) data[at + channel] = data[at + channel] * alpha + 128 * (1 - alpha);
        data[at + 3] = 255;
      }
    }
    const file = pathIn(entry, `look-${randomUUID()}.jpg`);
    try {
      await host.writePixels(pixels, file);
      return { lines, images: [jpeg(await readFile(file, 'base64'))] };
    } finally {
      await rm(file, { force: true }).catch(() => {});
    }
  }

  async function stage(entry: Entry, { label, code }: Extract<CreativeCall, { tool: 'creative_stage' }>): Promise<Outcome> {
    setNow(entry, label);
    const session = await ensureSession(entry);
    const folder = pathIn(entry, `motion-${randomUUID()}`);
    try {
      await mkdir(folder, { recursive: true });
      let run: SceneReply;
      try { run = await session.send({ op: 'run', code, motion: { folder, frames: MOTION_FRAMES, longSide: MOTION_SIDE } }, RUN_TIMEOUT_MS); }
      catch (error) { run = { id: 0, ok: false, error: plain(error) }; }
      entry.scripted = true;
      applyScene(entry, run);
      const lines = [run.ok ? `Done: ${label}` : `The script failed: ${run.error || 'unknown error'}`];
      if (run.output) lines.push(`Printed:\n${run.output}`);
      let shot: { frame: string; data: string } | undefined;
      try { shot = await takeShot(entry, session, run.changed ?? []); }
      catch (error) { lines.push(`No new view: ${plain(error)}`); }
      let saved = true;
      try { await saveScene(entry, session); }
      catch (error) {
        saved = false;
        lines.push(`The scene was not saved: ${plain(error)}`);
      }
      // Nobody watches without a screen, so the pictures are not read.
      const frames = opened && run.motion?.length ? await motionFrames(folder, run.motion) : [];
      addStep(entry, label, shot?.frame, !run.ok || !saved, true);
      if (frames.length) push({ type: 'creativeSceneMotion', id: entry.record.id, frames, changed: run.changed ?? [] });
      changed(entry);
      lines.push(...sceneReport(entry));
      return { lines, images: shot ? [jpeg(shot.data)] : [], isError: !run.ok || !saved };
    } finally {
      await rm(folder, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function motionFrames(folder: string, files: string[]): Promise<string[]> {
    try {
      return await Promise.all(files.slice(0, MOTION_FRAMES)
        .map(async file => `data:image/jpeg;base64,${await readFile(isAbsolute(file) ? file : join(folder, file), 'base64')}`));
    } catch (error) {
      host.log(`Could not read the moving pictures: ${plain(error)}`);
      return [];
    }
  }

  async function look(entry: Entry, call: Extract<CreativeCall, { tool: 'creative_look' }>): Promise<Outcome> {
    const session = await ensureSession(entry);
    let data: string;
    if (call.view === 'camera' && !call.subject && !call.small && call.frame === undefined) {
      data = (await takeShot(entry, session, entry.record.sceneShot?.changed ?? [])).data;
      changed(entry);
    } else data = await glance(entry, session, call.view, call.small ? SMALL_SIDE : PREVIEW_LONG_SIDE, call.subject, call.frame);
    return { lines: [`View of the 3D scene: ${call.subject ?? call.view}`, ...sceneReport(entry)], images: [jpeg(data)] };
  }

  async function milestone(entry: Entry, name: string): Promise<Outcome> {
    await adopt(entry);
    const { record } = entry;
    const session = hasScene(entry) ? await ensureSession(entry) : undefined;
    const layers = hasLayers(record);
    if (!layers && session && !record.sceneShot) await takeShot(entry, session, []);
    const scene = !layers && Boolean(record.sceneShot);
    if (layers) await composeFrame(entry);
    const source = scene ? record.sceneShot!.frame : record.frame;
    if (!source) throw new Error('Add a layer first, then save the milestone.');
    const index = record.milestones.findIndex(item => item.name.toLowerCase() === name.toLowerCase());
    const id = record.milestones[index]?.id ?? randomUUID();
    await mkdir(pathIn(entry, 'milestones'), { recursive: true });
    if (session) await command(entry, session, { op: 'save', blend: pathIn(entry, `milestones/${id}.blend`) });
    const frame = `frames/m-${randomUUID()}.jpg`;
    await copyFile(pathIn(entry, source), pathIn(entry, frame));
    if (record.picture && !scene) await store.saveMilestonePicture(record.id, id, record.picture);
    else await rm(pathIn(entry, `milestones/${id}.json`), { force: true });
    const saved = { id, name, at: now(), frame, ...(scene ? { scene: true } : {}) };
    if (index < 0) record.milestones.push(saved);
    else {
      const old = record.milestones[index].frame;
      record.milestones[index] = saved;
      dropFrame(entry, old);
    }
    changed(entry);
    return { lines: [`Saved the milestone "${name}".`] };
  }

  async function restore(entry: Entry, name: string): Promise<Outcome> {
    await adopt(entry);
    const { record } = entry;
    const wanted = record.milestones.find(item => item.name.toLowerCase() === name.toLowerCase());
    if (!wanted) {
      const names = record.milestones.map(item => item.name).join(', ');
      throw new Error(names ? `There is no milestone "${name}". Saved: ${names}.` : 'No milestone has been saved yet.');
    }
    const blend = pathIn(entry, `milestones/${wanted.id}.blend`);
    const saved = await store.milestonePicture(record.id, wanted.id);
    const label = `Went back to ${wanted.name}`;
    setNow(entry, label);
    const lines = [`${label}.`];
    let shot: { frame: string; data: string } | undefined;
    if (existsSync(blend)) {
      const session = await ensureSession(entry);
      await command(entry, session, { op: 'open', blend, ...sceneSize(entry) });
      if (entry.scripted) lines.push('The saved scene was opened, so variables from earlier scripts are gone. Get objects by name from bpy.data.');
      entry.scripted = false;
      await saveScene(entry, session);
      try { shot = await takeShot(entry, session, []); }
      catch (error) { lines.push(`No new view: ${plain(error)}`); }
      lines.push(...sceneReport(entry));
    }
    let picture = saved;
    // A milestone from before there were layers only has its flat picture.
    if (!saved && !wanted.scene) {
      const from = pathIn(entry, wanted.frame);
      if (!existsSync(from)) throw new Error('The saved picture of that milestone is missing.');
      const content = await importLayer(entry, from, Math.max(record.format.width, record.format.height));
      picture = { ...emptyPicture(), layers: [newLayer(randomUUID(), 'Picture', content, fullFrame(record.format))] };
    }
    assertPresent(entry);
    if (picture) {
      const current = record.picture ?? emptyPicture();
      const next = keepUserChanges(picture, current, wanted.at);
      const outcome = await publish(entry, label, next, replaceChanges(current, next), lines);
      return shot ? { ...outcome, images: [...outcome.images ?? [], jpeg(shot.data)] } : outcome;
    }
    addStep(entry, label, shot?.frame, false, true);
    changed(entry);
    return { lines, images: shot ? [jpeg(shot.data)] : [] };
  }

  /** One render at a time across all creatives, first come first served. */
  function render(entry: Entry, call: Extract<CreativeCall, { tool: 'creative_render' }>): Promise<Outcome> {
    const epoch = entry.epoch;
    if (renders++ > 0) setNow(entry, 'Waiting for another render');
    const result = renderTail.then(() => {
      assertPresent(entry);
      if (entry.epoch !== epoch) throw new Error('The render was cancelled because the creative was paused.');
      return exclusive(entry, () => renderLayer(entry, call));
    });
    renderTail = result.catch(() => {}).finally(() => { renders--; });
    return result;
  }

  /** The change that puts a render into the layer of that name, new or not. */
  function renderChange(
    entry: Entry, name: string, content: ImageContent, where: { start?: number; track?: number },
  ): { change: PictureChange; id: string } {
    const existing = entry.record.picture?.layers.find(layer => layer.name.toLowerCase() === name.toLowerCase());
    if (!existing) {
      const id = randomUUID();
      const { format } = entry.record;
      const placement = fullFrame(format);
      const picture = entry.record.picture ?? emptyPicture();
      const time = isVideo(entry) ? placedTime(picture, content, placement, format, where, format.fps!) : undefined;
      return { id, change: { do: 'add', layer: { ...newLayer(id, name, content, placement), ...(time ? { time } : {}) } } };
    }
    if (existing.content.type !== 'image' && !(isVideo(entry) && existing.content.type === 'video')) throw new Error(`"${existing.name}" is not a picture layer. Render into another one.`);
    return { id: existing.id, change: { do: 'content', layer: existing.id, content } };
  }

  /** How much of a layer file to cut off so its box hugs what is in it; undefined when nothing is. */
  async function cropFor(entry: Entry, content: ImageContent): Promise<LayerCrop | undefined> {
    const opaque = await opaqueOf(entry, content.file);
    return opaque && opaque.right > opaque.left ? cutoutCrop(opaque, content) : undefined;
  }

  /** Makes a rendered layer as large as what is in it, unless its crop was chosen by someone. */
  async function hugCutout(entry: Entry, before: Layer | undefined, made: Layer): Promise<void> {
    const crop = await cropFor(entry, made.content as ImageContent);
    if (!crop) return;
    const same = (other: LayerCrop | undefined): boolean => other !== undefined
      && (['left', 'top', 'right', 'bottom'] as const).every(side => Math.abs(other[side] - made.crop[side]) < 0.0005);
    const uncut = { left: 0, top: 0, right: 0, bottom: 0 };
    const automatic = same(uncut) || (before?.content.type === 'image' && same(await cropFor(entry, before.content)));
    if (!automatic || made.yours.crop !== undefined) return;
    made.placement = recropped(made.placement, made.crop, crop);
    made.crop = crop;
  }

  async function renderLayer(entry: Entry, call: Extract<CreativeCall, { tool: 'creative_render' }>): Promise<Outcome> {
    if (call.first !== undefined || call.from !== undefined) {
      if (!isVideo(entry)) throw new Error('Only a video can render a span. Leave out first, last, from and to.');
      return films.renderSpan(entry, call);
    }
    const { layer, label, subjects, samples } = call;
    const where = {
      ...(call.start === undefined ? {} : { start: call.start }),
      ...(call.track === undefined ? {} : { track: call.track }),
    };
    await adopt(entry);
    setNow(entry, 'Rendering the 3D scene');
    const { record } = entry;
    const { width, height } = record.format;
    const file = `layers/${randomUUID()}.png`;
    const content: ImageContent = { type: 'image', file, width, height };
    // Refused before the long render, not after it.
    applyChanges(record.picture ?? emptyPicture(), [renderChange(entry, layer, content, where).change], agentContext(entry, false));
    const session = await ensureSession(entry);
    if (!hasScene(entry)) await saveScene(entry, session);
    const temporary = pathIn(entry, `render-${randomUUID()}.png`);
    try {
      await command(entry, session, {
        op: 'render', file: temporary, ...(samples ? { samples } : {}), ...(subjects ? { subjects } : {}),
      }, RENDER_TIMEOUT_MS);
      const size = await pngSize(temporary);
      if (size.width !== width || size.height !== height) {
        throw new Error(`The picture came out ${size.width} x ${size.height} but it has to be ${width} x ${height}. Do not change the render resolution.`);
      }
      assertPresent(entry);
      await mkdir(pathIn(entry, 'layers'), { recursive: true });
      await rename(temporary, pathIn(entry, file));
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
    for (;;) {
      const seen = record.picture;
      const { change, id } = renderChange(entry, layer, content, where);
      const next = structuredClone(applyChanges(seen ?? emptyPicture(), [change], agentContext(entry, false)));
      const made = next.layers.find(item => item.id === id)!;
      if (subjects) await hugCutout(entry, seen?.layers.find(item => item.id === id), made);
      assertPresent(entry);
      // The user edited meanwhile: their change must be in what this is applied to.
      if (record.picture !== seen) continue;
      const shown: PictureChange = change.do === 'add' ? { do: 'add', layer: made } : change;
      return publish(entry, label, next, [shown], [`Rendered into the layer "${made.name}".`, describeLayer(made)]);
    }
  }

  /** A video is not exported here. Its problems are listed once, so the agent can fix or accept them. */
  async function finishVideo(entry: Entry): Promise<Outcome> {
    const picture = entry.record.picture ?? emptyPicture();
    if (!clipsOf(picture).some(clip => !clip.hidden)) {
      throw new Error('The video has no clip. Add some with creative_edit or creative_render, then finish.');
    }
    const warnings = videoWarnings(picture, entry.record.format.fps!);
    const listed = warnings.join('\n');
    if (listed && entry.warned !== listed) {
      entry.warned = listed;
      return { lines: ['Not finished yet. Check these:', ...warnings, 'Fix them, or call creative_finish again to accept them.'] };
    }
    await composeFrame(entry);
    changed(entry);
    entry.finished = true;
    return { lines: ['Finished. Tell the user in one or two sentences what you made, then end your turn.'] };
  }

  async function finish(entry: Entry): Promise<Outcome> {
    if (isVideo(entry)) return finishVideo(entry);
    await adopt(entry);
    if (!showsSomething(entry.record)) {
      throw new Error('The picture has no visible layer. Add one with creative_edit or creative_render, then finish.');
    }
    await composeFinal(entry);
    changed(entry);
    entry.finished = true;
    return { lines: ['Finished. Tell the user in one or two sentences what you made, then end your turn.'] };
  }

  /* Style changes ------------------------------------------------------------------------------------------ */

  /** Shows the user what the agent would change in its style. */
  async function suggestStyle(entry: Entry, call: Extract<CreativeCall, { tool: 'creative_suggest_style' }>): Promise<Outcome> {
    const { record } = entry;
    if (!record.processId) throw new Error('This creative has no style, so there is nothing to change.');
    const open = (): number => (record.styleChanges ?? []).filter(change => change.status === 'open').length;
    const full = 'The user still has several suggestions to answer. Do not add more now.';
    if (open() >= MAX_OPEN_CHANGES) throw new Error(full);
    // The agent reads a copy of the style in its chat's folder, so it may give that path.
    const copy = `${join(host.chatFolder(record.chatId) ?? options.root, 'style')}`.replace(/\\/g, '/').toLowerCase();
    const edits = call.changes.map(edit => {
      const path = edit.path.replace(/\\/g, '/');
      return path.toLowerCase().startsWith(`${copy}/`) ? { ...edit, path: path.slice(copy.length + 1) } : edit;
    });
    const { style, files } = await shelf.plan(record.processId, edits);
    assertPresent(entry);
    if (open() >= MAX_OPEN_CHANGES) throw new Error(full);
    record.styleChanges = [...(record.styleChanges ?? []), {
      id: randomUUID(), at: now(), title: call.title, description: call.description,
      styleId: style.id, styleName: style.name, status: 'open', files,
    }];
    changed(entry);
    return { lines: ['Suggested. The user sees it in the chat and decides; the style stays as it is until they accept it. Go on with your work, do not wait.'] };
  }

  async function answerStyleChange(id: string, changeId: string, accept: boolean): Promise<void> {
    const entry = find(id);
    const change = entry.record.styleChanges?.find(item => item.id === changeId);
    if (!change) throw new Error('This suggestion no longer exists.');
    if (change.status !== 'open' || answering.has(changeId)) throw new Error('This suggestion was already answered.');
    answering.add(changeId);
    try {
      if (accept) await shelf.apply(change.styleId, change.files);
      change.status = accept ? 'accepted' : 'declined';
    } finally {
      answering.delete(changeId);
    }
    entry.notices.push(accept
      ? `The user accepted your suggestion "${change.title}". It is part of the style now.`
      : `The user declined your suggestion "${change.title}". Do not suggest it again.`);
    changed(entry);
    if (accept) await refreshStyles().catch(error => host.log(`Could not read the styles again: ${plain(error)}`));
  }

  function runTool(entry: Entry, call: CreativeCall): Promise<Outcome> {
    switch (call.tool) {
      case 'creative_edit': return exclusive(entry, () => edit(entry, call));
      case 'creative_picture': return exclusive(entry, () => readBack(entry, call));
      case 'creative_footage': return exclusive(entry, async () => {
        if (!isVideo(entry)) throw new Error('creative_footage is only for videos.');
        return films.footage(entry, call);
      });
      case 'creative_stage': return exclusive(entry, () => stage(entry, call));
      case 'creative_look': return exclusive(entry, () => look(entry, call));
      case 'creative_milestone': return exclusive(entry, () => milestone(entry, call.name));
      case 'creative_restore': return exclusive(entry, () => restore(entry, call.name));
      case 'creative_render': return render(entry, call);
      case 'creative_finish': return exclusive(entry, () => finish(entry));
      case 'creative_suggest_style': return suggestStyle(entry, call);
    }
  }

  async function callTool(chatId: string, tool: string, args: Record<string, unknown>): Promise<ToolpackResult> {
    const entry = byChat(chatId);
    if (!entry) return { text: 'This chat has no creative.', isError: true };
    const epoch = entry.epoch;
    const parsed = parseCreativeCall(tool, args);
    let outcome: Outcome;
    try {
      outcome = parsed.ok ? await runTool(entry, parsed.call) : { lines: [parsed.error], isError: true };
    } catch (error) {
      outcome = { lines: [plain(error)], isError: true };
    }
    if (parsed.ok && entry.record.now && !['creative_look', 'creative_picture', 'creative_footage', 'creative_suggest_style'].includes(tool)) setNow(entry, undefined);
    outcome.lines.push(...entry.notices.splice(0));
    const text = outcome.lines.join('\n');
    const content: ToolpackContent[] = [{ type: 'text', text }];
    for (const image of outcome.images ?? []) content.push({ type: 'image', ...image });
    // A cancelled turn never reads this result, so its notes stay for later.
    const live = entry.epoch === epoch && !entry.removed && !disposed;
    const notes = live ? claimNotes(entry) : [];
    const told = live ? claimTold(entry) : new Map<string, string>();
    let suffix = userChangesText(told);
    if (notes.length) {
      try {
        const described = await describeNotes(entry, notes);
        if (entry.epoch === epoch && !entry.removed) {
          deliver(entry, notes);
          suffix = [suffix, described].filter(Boolean).join('\n\n');
        } else {
          returnTold(entry, told);
          suffix = '';
        }
      } catch (error) {
        host.log(`Could not attach notes: ${plain(error)}`);
      } finally {
        for (const note of notes) entry.claimed.delete(note.id);
      }
    }
    if (suffix) content.push({ type: 'text', text: suffix });
    return { text: suffix ? `${text}\n\n${suffix}` : text, content, ...(outcome.isError ? { isError: true } : {}) };
  }

  /* Notes and prompts -------------------------------------------------------------------------------------- */

  const pending = (entry: Entry): CreativeNote[] => entry.record.notes.filter(note => !note.delivered && !entry.claimed.has(note.id));

  /** Takes the waiting notes before anything is awaited, so nobody else sends them too. */
  function claimNotes(entry: Entry): CreativeNote[] {
    const notes = pending(entry);
    for (const note of notes) entry.claimed.add(note.id);
    return notes;
  }

  /** Taken like notes: given back when they did not reach the agent. */
  function claimTold(entry: Entry): Map<string, string> {
    const { told } = entry;
    entry.told = new Map();
    return told;
  }

  function returnTold(entry: Entry, told: Map<string, string>): void {
    entry.told = new Map([...told, ...entry.told]);
  }

  /** What is under a marked area: layers of the picture, or else subjects of the 3D scene. */
  async function coveredBy(entry: Entry, { area, moment }: Pick<CreativeNote, 'area' | 'moment'>): Promise<string[]> {
    const { subjects, format } = entry.record;
    let { picture } = entry.record;
    if (!area) return [];
    if (!picture?.layers.length) return subjectsUnder(area, subjects);
    // A note on a video is about the moment that was marked, or else the one its flat picture shows.
    if (isVideo(entry)) picture = frameAt(picture, toFrame(moment ?? entry.moment ?? 0, format.fps!), format.fps!, format).picture;
    const opaque = new Map<string, OpaqueBounds>();
    for (const layer of picture.layers) {
      const file = stillFile(layer.content);
      if (layer.hidden || !file || !isLayerFile(file)) continue;
      const found = await opaqueOf(entry, file);
      if (found) opaque.set(file, found);
    }
    return layersUnder(area, picture, format, file => opaque.get(file));
  }

  async function describeNotes(entry: Entry, notes: CreativeNote[]): Promise<string> {
    const { record } = entry;
    const text = notesText(await Promise.all(notes.map(async note => ({
      text: note.text,
      files: note.files,
      area: note.area,
      subjects: await (entry.covered.get(note.id) ?? coveredBy(entry, note)),
    }))));
    if (!record.project) return text;
    const files = await resolveMentions(notes.map(note => note.text).join('\n'), record.project.path);
    return files.length ? `${text}\nFiles mentioned:\n${files.map(file => `- @${file.mention}: ${file.path}`).join('\n')}` : text;
  }

  function deliver(entry: Entry, notes: CreativeNote[]): void {
    for (const note of notes) {
      note.delivered = true;
      entry.covered.delete(note.id);
    }
    entry.noteDue = true;
    changed(entry);
  }

  /** Starts a turn with `text` and any waiting notes; with `now` in place of the running one. Never rejects. */
  async function send(entry: Entry, text: string, shown: string, now = false): Promise<boolean> {
    const epoch = entry.epoch;
    const notes = claimNotes(entry);
    const told = claimTold(entry);
    let delivered = false;
    entry.sending++;
    entry.finished = false;
    entry.userPaused = false;
    clearTimeout(entry.settle);
    setStatus(entry, 'working');
    try {
      const suffix = notes.length ? await describeNotes(entry, notes) : '';
      if (entry.epoch !== epoch || entry.removed || disposed) return false;
      if (now) entry.handed = notes;
      await host.prompt(entry.record.chatId, [text, userChangesText(told), suffix].filter(Boolean).join('\n\n'), shown, now);
      delivered = true;
      if (entry.epoch !== epoch && entry.sending === 1 && !entry.removed) {
        // Stopped while the turn was starting, when there was nothing to stop yet.
        stopTurn(entry);
        entry.userPaused = true;
        if (entry.record.status === 'working') setStatus(entry, 'paused');
      }
      if (notes.length) deliver(entry, notes);
      return true;
    } catch (error) {
      if (entry.epoch === epoch && !disposed) setStatus(entry, 'error', plain(error));
      return false;
    } finally {
      entry.sending--;
      for (const note of notes) entry.claimed.delete(note.id);
      if (!delivered) returnTold(entry, told);
    }
  }

  const shownNote = (note: CreativeNote): string => [note.text, ...(note.files ?? []).map(file => file.name)].filter(Boolean).join('\n');
  const shownNotes = (entry: Entry): string => pending(entry).map(shownNote).join('\n');

  /** Gets an idle creative going again, from the very start when its agent never got the brief. */
  function resume(entry: Entry): void {
    entry.resumedAt = undefined;
    entry.userPaused = false;
    entry.finished = false;
    if (!entry.record.chatId || !entry.prompted) {
      setStatus(entry, 'starting');
      void begin(entry);
    } else {
      void send(entry, resumePrompt(entry.record), shownNotes(entry) || 'Continue');
    }
  }

  /** Prepares the chat, then gives the agent the brief. */
  async function begin(entry: Entry): Promise<void> {
    const epoch = entry.epoch;
    const stale = (): boolean => entry.removed || disposed || entry.epoch !== epoch;
    const { record } = entry;
    try {
      if (!record.chatId) {
        // Shared, so a pause and resume during this cannot make a second chat.
        entry.chat ??= host.createChat({ name: record.name, project: record.project }).finally(() => { entry.chat = undefined; });
        const chatId = await entry.chat;
        if (entry.removed) releaseChat(chatId);
        if (entry.removed || disposed) return;
        record.chatId = chatId;
        changed(entry);
      }
      if (stale()) return;
      const assets = record.project ? await resolveMentions(record.brief, record.project.path) : [];
      if (stale()) return;
      // No style, or one that is gone: another style's instructions would change the look.
      if (record.processId) await loadStyles();
      const chosen = styles.find(item => item.id === record.processId);
      const style = chosen && await handOver(chosen, record.chatId);
      if (stale()) return;
      const again = record.steps.length ? resumePrompt(record) : '';
      const earlier = record.notes.filter(note => note.delivered);
      const text = [startPrompt(record, style, assets), earlier.length ? earlierNotesText(earlier) : '', again].filter(Boolean).join('\n\n');
      // A turn that ends before the prompt resolves must already count as prompted.
      entry.prompted = true;
      record.now = 'Working on the brief';
      const shown = record.cleared ? shownNotes(entry) || 'Continue' : record.brief;
      if (!await send(entry, text, shown)) entry.prompted = false;
      else if (record.cleared && entry.prompted) {
        delete record.cleared;
        changed(entry);
      }
    } catch (error) {
      if (!stale()) setStatus(entry, 'error', plain(error));
    }
  }

  /* Turns -------------------------------------------------------------------------------------------------- */

  function setTurn(chatId: string, state: 'running' | 'stopped' | 'ended'): void {
    const entry = byChat(chatId);
    if (!entry || disposed) return;
    clearTimeout(entry.settle);
    if (state === 'stopped') stopWork(entry);
    if (state === 'running') {
      entry.handed = [];
      const { status } = entry.record;
      if (status === 'paused' || status === 'done' || status === 'error') {
        entry.finished = false;
        entry.userPaused = false;
        setStatus(entry, 'working');
      }
      return;
    }
    entry.settle = setTimeout(() => settle(entry, state), settleMs);
  }

  /** The turn really ended. */
  function settle(entry: Entry, state: 'stopped' | 'ended'): void {
    if (entry.removed || disposed) return;
    if (entry.sending) {
      entry.settle = setTimeout(() => settle(entry, state), settleMs);
      return;
    }
    const { status } = entry.record;
    if (entry.userPaused || (status !== 'working' && status !== 'waiting')) return;
    // Stop in the chat means stop: waiting notes go out when the user resumes.
    if (state === 'stopped') setStatus(entry, entry.finished ? 'done' : 'paused');
    else if (pending(entry).length) void send(entry, '', shownNotes(entry));
    else if (entry.finished) setStatus(entry, 'done');
    else if (entry.resumedAt === entry.stepsMade) setStatus(entry, 'paused', UNFINISHED_PROBLEM);
    else {
      entry.resumedAt = entry.stepsMade;
      void send(entry, resumePrompt(entry.record), 'Continue');
    }
  }

  function setWaiting(chatId: string, reason: string | undefined): void {
    const entry = byChat(chatId);
    if (!entry || disposed) return;
    const { status } = entry.record;
    if (reason !== undefined && (status === 'working' || status === 'waiting')) setStatus(entry, 'waiting', reason);
    else if (reason === undefined && status === 'waiting') setStatus(entry, 'working');
  }

  /** Ends what the agent has running that does not end with its turn: imports and renders. */
  function stopWork(entry: Entry): void {
    entry.turn.abort();
    entry.turn = new AbortController();
  }

  function cancel(entry: Entry): void {
    stopWork(entry);
    entry.epoch++;
    entry.finished = false;
    // A cancelled turn may not have read the guide.
    entry.guided = false;
    for (const note of entry.handed) note.delivered = false;
    entry.handed = [];
    clearTimeout(entry.settle);
  }

  function stopTurn(entry: Entry): void {
    if (!entry.record.chatId) return;
    try { host.stop(entry.record.chatId); }
    catch (error) { host.log(`Could not stop a creative's turn: ${plain(error)}`); }
  }

  /** Without its creative the chat would be in no list at all. */
  function releaseChat(chatId: string): void {
    if (!chatId) return;
    try { host.releaseChat(chatId); }
    catch (error) { host.log(`Could not release a creative's chat: ${plain(error)}`); }
  }

  const isBusy = ({ record: { status } }: Entry): boolean => status === 'working' || status === 'waiting' || status === 'starting';

  async function clearContext(chatId: string, clear: () => Promise<void>, message?: CreativeMessage): Promise<void> {
    const entry = byChat(chatId);
    if (!entry || disposed) return clear();
    const goOn = isBusy(entry);
    cancel(entry);
    entry.userPaused = true;
    if (goOn) setStatus(entry, 'paused');
    stopTurn(entry);
    // A prompt on its way would start the old turn in the cleared chat.
    for (let waited = 0; entry.sending && waited < QUIET_MS; waited += 50) await new Promise(done => setTimeout(done, 50));
    await clear();
    if (entry.removed || disposed) return;
    entry.prompted = false;
    entry.record.cleared = true;
    changed(entry);
    if (message && (message.text.trim() || message.files?.length)) await addNote(entry.record.id, message);
    else if (goOn) resume(entry);
  }

  async function takeMessage(chatId: string, message: CreativeMessage): Promise<boolean> {
    const entry = byChat(chatId);
    if (!entry?.record.cleared || disposed) return false;
    await addNote(entry.record.id, message);
    return true;
  }

  function chatDeleted(chatId: string): void {
    const entry = byChat(chatId);
    if (!entry || disposed) return;
    cancel(entry);
    entry.record.chatId = '';
    entry.prompted = false;
    setStatus(entry, 'paused', 'Its chat was deleted. Resume to continue in a new one.');
  }

  /* Requests ----------------------------------------------------------------------------------------------- */

  async function start(draft: CreativeDraft, startedBy?: Creative['startedBy']): Promise<Creative> {
    const brief = String(draft?.brief ?? '').trim();
    if (!brief) throw new Error('Say what you want to make.');
    if (brief.length > MAX_BRIEF) throw new Error('The brief is too long.');
    const kind = draft.kind === 'video' ? 'video' : 'thumbnail';
    const format = kind === 'video' ? checkedVideoFormat(draft.format) : checkedFormat(draft.format);
    if (draft.processId) await loadStyles();
    const chosen = styles.find(item => item.id === draft.processId && item.kind === kind);
    const wrong = chosen ? undefined : broken.find(item => item.id === draft.processId);
    if (wrong) throw new Error(`The style "${wrong.name}" cannot be used. ${wrong.problem}`);
    if (draft.processId && !chosen) throw new Error('That style no longer exists. Pick another one.');
    const project = checkedProject(draft.project);
    const at = now();
    const record: Creative = {
      id: randomUUID(), chatId: '', ...(startedBy ? { startedBy } : {}), kind, name: nameFrom(brief), brief, ...(project ? { project } : {}),
      processId: chosen?.id ?? '', processName: chosen?.name ?? '', format, status: 'starting', createdAt: at, updatedAt: at,
      revision: 0, subjects: [], checks: [], steps: [], milestones: [], notes: [],
    };
    const entry = newEntry(record);
    changed(entry);
    const answer = structuredClone(record);
    void begin(entry);
    return answer;
  }

  /** Saves what the user attached where the agent may read it: its chat's folder, or the creative's own while there is none. */
  async function saveFiles(entry: Entry, uploads: CreativeUpload[]): Promise<CreativeNoteFile[]> {
    if (!Array.isArray(uploads) || uploads.length > MAX_FILES) throw new Error(`Attach up to ${MAX_FILES} files.`);
    const contents = uploads.map(upload => Buffer.from(String(upload?.data ?? ''), 'base64'));
    if (contents.some(content => !content.length)) throw new Error('An attached file is empty.');
    if (contents.some(content => content.length > MAX_FILE_BYTES) || contents.reduce((sum, content) => sum + content.length, 0) > MAX_FILES_BYTES) {
      throw new Error('Files must be under 10 MB each and 20 MB in total.');
    }
    const { chatId, id } = entry.record;
    const folder = join((chatId && host.chatFolder(chatId)) || store.folder(id), 'attachments');
    await mkdir(folder, { recursive: true });
    return Promise.all(contents.map(async (content, index) => {
      const name = basename(String(uploads[index].name || 'file')).slice(0, 200);
      const extension = extname(name).replace(/[^.\w]/g, '').slice(0, 12);
      const path = join(folder, `${safeFileName(basename(name, extname(name))).slice(0, 40)}-${randomUUID().slice(0, 8)}${extension}`);
      await writeFile(path, content);
      return { name, path };
    }));
  }

  async function addNote(id: string, { text, files: uploads, area, moment, mode }: Omit<Request<'creativeNote'>, 'type' | 'id'>): Promise<void> {
    const entry = find(id);
    const clean = String(text ?? '').trim();
    if (!clean && !uploads?.length) throw new Error('Write the note first.');
    if (clean.length > MAX_NOTE) throw new Error('The note is too long.');
    const files = uploads?.length ? await saveFiles(entry, uploads) : [];
    assertPresent(entry);
    const marked = cleanArea(area);
    const note: CreativeNote = {
      id: randomUUID(),
      text: clean,
      ...(files.length ? { files } : {}),
      at: now(),
      ...(marked ? { area: marked } : {}),
      ...(marked && isVideo(entry) && Number.isFinite(moment) ? { moment: Math.max(0, moment!) } : {}),
      delivered: false,
    };
    // Looked up now, because the picture may have changed by the time the agent reads the note.
    if (marked) entry.covered.set(note.id, coveredBy(entry, note).catch(() => []));
    entry.record.notes.push(note);
    changed(entry);
    const { status, chatId } = entry.record;
    if (isBusy(entry)) {
      // A prompt that is on its way takes the note along, or the next step does.
      if (mode !== 'now' || status === 'starting' || entry.sending || !entry.prompted) return;
      entry.resumedAt = undefined;
      // The step that is cut off may have been the one with the guide.
      entry.guided = false;
      void send(entry, 'The user stopped the step you were in to tell you this. Act on it, then go on with the rest of the work.', shownNotes(entry), true);
      return;
    }
    if (!chatId || !entry.prompted) resume(entry);
    else {
      entry.resumedAt = undefined;
      void send(entry, '', shownNotes(entry));
    }
  }

  function pause(id: string): void {
    const entry = find(id);
    const { status } = entry.record;
    if (status === 'done' || status === 'paused') {
      // Nothing should be running, but if something is, this is what the user wants gone.
      entry.userPaused = true;
      stopTurn(entry);
      return;
    }
    cancel(entry);
    entry.userPaused = true;
    stopTurn(entry);
    setStatus(entry, 'paused');
  }

  function renameCreative(id: string, name: string): void {
    const entry = find(id);
    const clean = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
    if (!clean) throw new Error('Give it a name.');
    entry.record.name = clean;
    changed(entry);
    if (!entry.record.chatId) return;
    try { host.renameChat(entry.record.chatId, clean); }
    catch (error) { host.log(`Could not rename a creative's chat: ${plain(error)}`); }
  }

  async function remove(id: string): Promise<void> {
    const entry = find(id);
    cancel(entry);
    entry.removed = true;
    entry.gone.abort();
    entries.delete(id);
    clearTimeout(entry.idle);
    clearTimeout(entry.redraw);
    stopTurn(entry);
    releaseChat(entry.record.chatId);
    push({ type: 'creativeRemoved', id });
    if (entry.record.startedBy) host.agentWorkRemoved?.(workOf(entry));
    // Closing first makes whatever Blender is doing fail instead of finishing.
    await closeSession(entry);
    await entry.chain;
    await entry.drawing;
    await closeSession(entry);
    await store.remove(id);
  }

  async function loadStyles(): Promise<void> {
    ({ styles, broken } = await shelf.list());
  }

  const stylesForScreen = () => ({ processes: styles.map(styleCard), brokenProcesses: broken });

  /** Reads the styles again, which agents write on their own, and tells the screen when something is different. */
  async function refreshStyles(): Promise<void> {
    if (!opened || disposed) return;
    const before = JSON.stringify(stylesForScreen());
    await loadStyles();
    const after = stylesForScreen();
    if (JSON.stringify(after) !== before) push({ type: 'creativeProcesses', ...after });
  }

  /** A style's cover for its card, as a data URL. */
  async function styleCover(id: string): Promise<string> {
    const file = await shelf.cover(id);
    const extension = coverExtension(file);
    const temporary = join(options.root, `cover-${randomUUID()}.${extension}`);
    try {
      await host.writePixels(await host.readPixels(file, COVER_SIDE), temporary);
      return `data:image/${extension === 'png' ? 'png' : 'jpeg'};base64,${await readFile(temporary, 'base64')}`;
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  /** Puts the style in the chat's own folder, so its agent may read it and a change of the style later does not matter. */
  async function handOver(style: Style, chatId: string): Promise<Style> {
    const folder = host.chatFolder(chatId);
    if (!folder || !style.files.length) return style;
    const target = join(folder, 'style');
    try {
      await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      return await shelf.copy(style.id, target);
    } catch (error) {
      host.log(`Could not copy the style "${style.name}" to its chat: ${(error as Error).message}`);
      return style;
    }
  }

  async function exportFinal(id: string): Promise<string | undefined> {
    const entry = find(id);
    if (isVideo(entry)) return films.exportVideo(entry, safeFileName(entry.record.name));
    await adopt(entry);
    const finished = pathIn(entry, 'final.png');
    const nothing = (): boolean => !showsSomething(entry.record) && !(entry.record.final && existsSync(finished));
    if (nothing()) throw new Error('There is no picture to export yet.');
    const folder = await host.pick({ kind: 'folder', title: 'Export the picture to' });
    if (!folder) return undefined;
    assertPresent(entry);
    const name = safeFileName(entry.record.name);
    let stem = name;
    for (let n = 2; existsSync(join(folder, `${stem}.png`)); n++) stem = `${name} ${n}`;
    const temporary = pathIn(entry, `final-${randomUUID()}.png`);
    try {
      const { picture, format } = entry.record;
      if (picture && showsSomething(entry.record)) {
        const { width, height } = format;
        await host.writePixels(await draw(entry, () => composePicture(entry, picture, { width, height })), temporary);
      } else await copyFile(finished, temporary);
      await copyFile(temporary, join(folder, `${stem}.png`), constants.COPYFILE_EXCL);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
    return folder;
  }

  function forAgent(chatId: string): CreativesForAgent {
    const own = (id: string): Entry => {
      const entry = entries.get(id);
      if (entry?.record.startedBy?.chatId !== chatId) throw new Error(`You started no creative with the id "${id}".`);
      return entry;
    };
    return {
      start: async draft => workOf(find((await start(draft, { chatId, awaiting: true })).id)),
      list: () => [...entries.values()]
        .filter(entry => entry.record.startedBy?.chatId === chatId)
        .sort((a, b) => a.record.createdAt - b.record.createdAt)
        .map(workOf),
      async note(id, text) {
        const entry = own(id);
        await addNote(id, { text });
        entry.record.startedBy = { chatId, awaiting: true };
        changed(entry);
        return workOf(entry);
      },
      pause(id) {
        const entry = own(id);
        // Whoever stops it needs no message that it stopped.
        entry.record.startedBy = { chatId };
        if (isBusy(entry)) pause(id);
        return workOf(entry);
      },
      async styles() {
        await loadStyles();
        return { usable: styles.map(styleCard), broken };
      },
    };
  }

  const handlers: Handlers = {
    creativesOpen: async () => {
      const state = await blender.find().catch(error => {
        host.log(`Could not look for Blender: ${plain(error)}`);
        return {};
      });
      for (const entry of [...entries.values()]) {
        await adopt(entry).catch(error => host.log(`Could not make layers for a creative: ${plain(error)}`));
      }
      opened = true;
      const creatives = [...entries.values()].map(entry => structuredClone(entry.record)).sort((a, b) => b.createdAt - a.createdAt);
      const video = await options.video.find().catch(error => {
        host.log(`Could not look for the video tools: ${plain(error)}`);
        return { ready: false, canInstall: false };
      });
      await loadStyles();
      return { blender: state, video, mediaBase: options.mediaBase, ...stylesForScreen(), creatives };
    },
    creativeStart: message => start(message.draft),
    creativeNote: message => addNote(message.id, message),
    creativePause: message => pause(message.id),
    creativeResume: message => {
      const entry = find(message.id);
      const { status } = entry.record;
      if (status !== 'working' && status !== 'starting' && status !== 'waiting') resume(entry);
    },
    creativeStyleChange: message => answerStyleChange(message.id, message.changeId, message.accept === true),
    creativeRename: message => renameCreative(message.id, message.name),
    creativeDelete: message => remove(message.id),
    creativeImage: message => image(message.id, message.file, message.longSide),
    creativeEdit: message => userEdit(message.id, message.changes),
    creativeUndo: message => timeTravel(message.id, 'undo'),
    creativeRedo: message => timeTravel(message.id, 'redo'),
    creativeAddImage: message => userImage(message.id, message.layer, message.at),
    creativeText: message => userText(message.id, message.layer, message.text, message.at),
    creativeMedia: message => {
      const entry = find(message.id);
      if (!isMediaFile(message.file)) throw new Error('There is no such recording.');
      return options.video.info(pathIn(entry, message.file));
    },
    creativeStopExport: message => find(message.id).exporting?.abort(),
    creativeInstallVideo: () => options.video.install(),
    creativeAssets: message => message.project ? findAssets(message.project, String(message.query ?? '')) : [],
    creativeRemoveProcess: async message => {
      await shelf.remove(message.id);
      await refreshStyles();
    },
    creativeRefreshProcesses: refreshStyles,
    creativeProcessCover: message => styleCover(message.id),
    creativeExport: message => exportFinal(message.id),
    creativeChooseBlender: async () => {
      const path = await host.pick({ kind: 'file', title: 'Choose the Blender program' });
      return path ? blender.choose(path) : blender.find();
    },
  };

  for (const record of store.load()) {
    const entry = newEntry(record);
    last = Math.max(last, record.updatedAt);
    if (hasScene(entry)) record.scene = true;
    if (record.status === 'starting' || record.status === 'working' || record.status === 'waiting') {
      setStatus(entry, 'paused', CLOSED_PROBLEM);
    }
  }
  loaded = true;

  return {
    async request(message) {
      try {
        if (disposed) throw new Error('Unify is closing.');
        if (!Object.hasOwn(handlers, message.type)) throw new Error('Unknown request.');
        const handler = handlers[message.type] as (value: unknown) => unknown;
        return await handler(message) as never;
      } catch (error) {
        throw new Error(plain(error));
      }
    },
    forAgent,
    ownsChat: chatId => byChat(chatId) !== undefined,
    callTool,
    refreshStyles,
    setTurn,
    setWaiting,
    clearContext,
    message: takeMessage,
    chatDeleted,
    async dispose() {
      // Before closing, so the flat copies on disk match the layers.
      await Promise.all([...entries.values()].filter(entry => entry.redraw).map(redraw));
      disposed = true;
      await Promise.all([...entries.values()].map(async entry => {
        entry.gone.abort();
        clearTimeout(entry.settle);
        clearTimeout(entry.idle);
        clearTimeout(entry.redraw);
        await closeSession(entry);
        await entry.chain;
        await entry.drawing;
        await closeSession(entry);
      }));
      options.video.dispose();
      await store.flush();
    },
  };
}
