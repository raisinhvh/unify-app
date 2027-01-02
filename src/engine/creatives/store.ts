/**
 * Creatives on disk: one folder per creative under the root. Styles are in styles.ts. Loading is synchronous so
 * the manager knows which chats are creatives from its first moment.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { isLayerFile, readPicture, type Picture } from './picture';
import {
  MAX_FORMAT_SIZE, MIN_FORMAT_SIZE, VIDEO_RATES,
  type Creative, type CreativeCheck, type CreativeMilestone, type CreativeNote, type CreativeStatus,
   type CreativeStep, type FrameArea, type SceneShot, type SceneSubject, type StyleChange, type StyleChangeFile,
} from './types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMAGE_NAME = /^(frames\/[A-Za-z0-9_-]{1,80}\.jpg|final\.png)$/;
const STATUSES: readonly CreativeStatus[] = ['starting', 'working', 'waiting', 'paused', 'done', 'error'];

export const isImageName = (file: unknown): file is string => typeof file === 'string' && (IMAGE_NAME.test(file) || isLayerFile(file));

/* Reading what may be old or hand edited ------------------------------------------------------------------- */

type Loose = Record<string, unknown>;

const object = (value: unknown): Loose | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Loose : undefined;
const text = (value: unknown, fallback = ''): string => typeof value === 'string' ? value : fallback;
const number = (value: unknown, fallback = 0): number => typeof value === 'number' && Number.isFinite(value) ? value : fallback;

function list<T>(value: unknown, read: (item: Loose) => T | undefined): T[] {
  if (!Array.isArray(value)) return [];
  const items: T[] = [];
  for (const raw of value) {
    const item = object(raw);
    const parsed = item && read(item);
    if (parsed) items.push(parsed);
  }
  return items;
}

function readArea(value: unknown): FrameArea | undefined {
  const raw = object(value);
  if (!raw || ![raw.x, raw.y, raw.width, raw.height].every(part => typeof part === 'number' && Number.isFinite(part))) return undefined;
  return { x: raw.x as number, y: raw.y as number, width: raw.width as number, height: raw.height as number };
}

function readSubject(raw: Loose): SceneSubject | undefined {
  if (!text(raw.name)) return undefined;
  const box = readArea(raw.box);
  return { name: text(raw.name), ...(box ? { box } : {}), backdrop: raw.backdrop === true };
}

const readCheck = (raw: Loose): CreativeCheck | undefined =>
  text(raw.text) ? { id: text(raw.id), level: raw.level === 'warn' ? 'warn' : 'ok', text: text(raw.text) } : undefined;

function readStep(raw: Loose): CreativeStep | undefined {
  if (!text(raw.id)) return undefined;
  return {
    id: text(raw.id),
    label: text(raw.label),
    at: number(raw.at),
    ...(isImageName(raw.frame) ? { frame: raw.frame } : {}),
    ...(raw.failed === true ? { failed: true } : {}),
    ...(raw.fromNote === true ? { fromNote: true } : {}),
    ...(raw.scene === true ? { scene: true } : {}),
    ...(typeof raw.moment === 'number' && Number.isFinite(raw.moment) ? { moment: raw.moment } : {}),
  };
}

/** The id becomes a file name, so it must be one of ours. */
function readMilestone(raw: Loose): CreativeMilestone | undefined {
  const id = text(raw.id);
  if (!UUID.test(id) || !text(raw.name) || !isImageName(raw.frame)) return undefined;
  return { id, name: text(raw.name), at: number(raw.at), frame: raw.frame, ...(raw.scene === true ? { scene: true } : {}) };
}

function readShot(value: unknown): SceneShot | undefined {
  const raw = object(value);
  if (!raw || !isImageName(raw.frame)) return undefined;
  const changed = Array.isArray(raw.changed) ? raw.changed.filter((name): name is string => typeof name === 'string') : [];
  return { frame: raw.frame, at: number(raw.at), changed };
}

function readNote(raw: Loose): CreativeNote | undefined {
  const files = list(raw.files, item => text(item.path) ? { name: text(item.name), path: text(item.path) } : undefined);
  if (!text(raw.id) || (!text(raw.text) && !files.length)) return undefined;
  const area = readArea(raw.area);
  return {
    id: text(raw.id),
    text: text(raw.text),
    ...(files.length ? { files } : {}),
    at: number(raw.at),
    ...(area ? { area } : {}),
    ...(typeof raw.moment === 'number' && Number.isFinite(raw.moment) ? { moment: raw.moment } : {}),
    delivered: raw.delivered === true,
  };
}

/** One with nothing to change, or with an edit that cannot be read, could do something else than it says. */
function readStyleChange(raw: Loose): StyleChange | undefined {
  const files = list(raw.files, (item): StyleChangeFile | undefined => {
    const edits = list(item.edits, edit => typeof edit.before === 'string' && typeof edit.after === 'string'
      ? { before: edit.before, after: edit.after }
      : undefined);
    return text(item.path) && edits.length && edits.length === (item.edits as unknown[]).length
      ? { path: text(item.path), ...(item.added === true ? { added: true } : {}), edits }
      : undefined;
  });
  if (!text(raw.id) || !text(raw.title) || !files.length || files.length !== (raw.files as unknown[]).length) return undefined;
  return {
    id: text(raw.id),
    at: number(raw.at),
    title: text(raw.title),
    description: text(raw.description),
    styleId: text(raw.styleId),
    styleName: text(raw.styleName),
    status: raw.status === 'accepted' || raw.status === 'open' ? raw.status : 'declined',
    files,
  };
}

/** Throws when the record cannot be trusted enough to show. */
function readCreative(value: unknown, id: string): Creative {
  const raw = object(value);
  if (!raw || raw.id !== id) throw new Error('it is not a creative record for this folder');
  const format = object(raw.format);
  const width = number(format?.width);
  const height = number(format?.height);
  const fits = (size: number): boolean => Number.isInteger(size) && size >= MIN_FORMAT_SIZE && size <= MAX_FORMAT_SIZE;
  if (!fits(width) || !fits(height)) throw new Error('its format size is invalid');
  const project = object(raw.project);
  const final = object(raw.final);
  const startedBy = object(raw.startedBy);
  const createdAt = number(raw.createdAt);
  const kind = raw.kind === 'video' ? 'video' : 'thumbnail';
  const fps = kind === 'video' ? (VIDEO_RATES.includes(number(format?.fps)) ? number(format?.fps) : 30) : undefined;
  const picture = readPicture(raw.picture);
  const sceneShot = readShot(raw.sceneShot);
  const styleChanges = list(raw.styleChanges, readStyleChange);
  return {
    id,
    chatId: text(raw.chatId),
    ...(text(startedBy?.chatId)
      ? { startedBy: { chatId: text(startedBy?.chatId), ...(startedBy?.awaiting === true ? { awaiting: true } : {}) } }
      : {}),
    kind,
    name: text(raw.name) || 'Creative',
    brief: text(raw.brief),
    ...(project && text(project.path) ? { project: { name: text(project.name), path: text(project.path) } } : {}),
    processId: text(raw.processId),
    processName: text(raw.processName),
    format: { id: text(format?.id, 'custom'), label: text(format?.label, 'Custom'), width, height, ...(fps ? { fps } : {}) },
    status: STATUSES.includes(raw.status as CreativeStatus) ? raw.status as CreativeStatus : 'paused',
    ...(text(raw.problem) ? { problem: text(raw.problem) } : {}),
    ...(text(raw.now) ? { now: text(raw.now) } : {}),
    createdAt,
    updatedAt: number(raw.updatedAt, createdAt),
    ...(raw.cleared === true ? { cleared: true } : {}),
    ...(picture ? { picture } : {}),
    ...(isImageName(raw.frame) ? { frame: raw.frame } : {}),
    revision: number(raw.revision),
    ...(sceneShot ? { sceneShot } : {}),
    subjects: list(raw.subjects, readSubject),
    checks: list(raw.checks, readCheck),
    steps: list(raw.steps, readStep),
    milestones: list(raw.milestones, readMilestone),
    notes: list(raw.notes, readNote),
    ...(styleChanges.length ? { styleChanges } : {}),
    ...(final && isImageName(final.file)
      ? { final: { file: final.file, at: number(final.at), width: number(final.width), height: number(final.height) } }
      : {}),
  };
}

/* Writing -------------------------------------------------------------------------------------------------- */

async function writeAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, content);
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(temporary, path);
      return;
    } catch (error) {
      // Windows refuses for a moment while something else has the file open.
      if (attempt >= 5) {
        await rm(temporary, { force: true });
        throw error;
      }
      await new Promise(done => setTimeout(done, 20 * (attempt + 1)));
    }
  }
}

export class CreativeStore {
  public readonly root: string;
  /** The write that has not started yet, per file; later saves join it. */
  private readonly queued = new Map<string, Promise<void>>();
  private readonly writing = new Map<string, Promise<void>>();
  private readonly removed = new Set<string>();

  public constructor(root: string, private readonly log: (line: string) => void = () => {}) {
    this.root = resolve(root);
  }

  /** The creative's folder. Refuses anything that is not a direct child of the root. */
  public folder(id: string): string {
    const path = resolve(this.root, id);
    if (!UUID.test(id) || dirname(path) !== this.root) throw new Error('There is no such creative.');
    return path;
  }

  public load(): Creative[] {
    let names: string[];
    try { names = readdirSync(this.root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name); }
    catch { return []; }
    const creatives: Creative[] = [];
    for (const name of names) {
      const path = join(this.root, name, 'creative.json');
      if (!UUID.test(name) || !existsSync(path)) continue;
      try {
        creatives.push(readCreative(JSON.parse(readFileSync(path, 'utf8')), name));
        this.tidy(join(this.root, name));
      }
      catch (error) { this.log(`Skipped ${path}: ${(error as Error).message}`); }
    }
    return creatives;
  }

  /** Removes what only mattered while Unify ran. Never call it later: undo can bring a layer picture back. */
  private tidy(folder: string): void {
    const names = (path: string): string[] => {
      try { return readdirSync(path); }
      catch { return []; }
    };
    const referenced = new Set<string>();
    try {
      for (const name of names(folder).filter(item => /^(motion|small|final|render|look)-/.test(item))) {
        rmSync(join(folder, name), { recursive: true, force: true });
      }
      const milestones = names(join(folder, 'milestones')).filter(item => item.endsWith('.json')).map(item => join('milestones', item));
      for (const file of ['creative.json', ...milestones]) {
        const content = readFileSync(join(folder, file), 'utf8');
        // A record that cannot be read may refer to anything, so nothing is deleted then.
        JSON.parse(content);
        for (const [found] of content.matchAll(/layers\/[A-Za-z0-9_-]{1,80}\.png/g)) referenced.add(found);
        // The sidecar, the strip and the copied original share the recording's id.
        for (const [, id] of content.matchAll(/media\/([A-Za-z0-9_-]{1,80})\.(?:mp4|m4a)/g)) referenced.add(`media/${id}`);
      }
      for (const name of names(join(folder, 'layers'))) {
        const file = `layers/${name}`;
        if (isLayerFile(file) && !referenced.has(file)) rmSync(join(folder, file), { force: true });
      }
      for (const name of names(join(folder, 'media'))) {
        if (!referenced.has(`media/${name.split('.')[0]}`)) rmSync(join(folder, 'media', name), { recursive: true, force: true });
      }
    } catch (error) {
      this.log(`Could not tidy ${folder}: ${(error as Error).message}`);
    }
  }

  /** The layers as they were at a milestone. */
  public saveMilestonePicture(id: string, milestone: string, picture: Picture): Promise<void> {
    return writeAtomic(join(this.folder(id), 'milestones', `${milestone}.json`), JSON.stringify(picture));
  }

  /** Undefined for a milestone saved without layers. */
  public async milestonePicture(id: string, milestone: string): Promise<Picture | undefined> {
    let content: string;
    try { content = await readFile(join(this.folder(id), 'milestones', `${milestone}.json`), 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    let picture: Picture | undefined;
    try { picture = readPicture(JSON.parse(content)); }
    catch { /* reported below */ }
    if (!picture) throw new Error('The saved layers of that milestone cannot be read.');
    return picture;
  }

  /** Saves the record as it is when the write starts, so a burst of changes costs one write. */
  public save(creative: Creative): Promise<void> {
    if (this.removed.has(creative.id)) return Promise.resolve();
    const path = join(this.folder(creative.id), 'creative.json');
    return this.write(creative.id, path, () => this.removed.has(creative.id) ? undefined : JSON.stringify(creative, null, 2));
  }

  public async remove(id: string): Promise<void> {
    const path = this.folder(id);
    this.removed.add(id);
    await this.queued.get(id)?.catch(() => {});
    await this.writing.get(id)?.catch(() => {});
    await rm(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }

  /** Waits for every pending write. */
  public async flush(): Promise<void> {
    await Promise.allSettled([...this.writing.values(), ...this.queued.values()]);
  }

  /** The name comes from the screen, so only names this store writes are read. */
  public async image(id: string, file: string): Promise<string> {
    if (!isImageName(file)) throw new Error('There is no such picture.');
    const path = join(this.folder(id), file);
    let data: Buffer;
    try { data = await readFile(path); }
    catch { throw new Error('That picture is no longer there.'); }
    return `data:image/${file.endsWith('.png') ? 'png' : 'jpeg'};base64,${data.toString('base64')}`;
  }

  private write(key: string, path: string, content: () => string | undefined): Promise<void> {
    const waiting = this.queued.get(key);
    if (waiting) return waiting;
    const next: Promise<void> = (this.writing.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        this.queued.delete(key);
        this.writing.set(key, next);
        const value = content();
        if (value !== undefined) await writeAtomic(path, value);
      })
      .finally(() => { if (this.writing.get(key) === next) this.writing.delete(key); });
    this.queued.set(key, next);
    return next;
  }
}
