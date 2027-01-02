/**
 * Styles on disk. A style is a folder, `<root>/<id>/`, which an agent in a normal chat writes with its own file tools
 * (media/skills/creative-styles/SKILL.md, which repeats the rules below and has to be kept in step with them):
 *
 *   STYLE.md     name, description, kind and optional cover at the top, then how to work
 *   anything     more .md files, reference pictures, fonts, sounds, scripts, in subfolders if needed
 *
 * Nothing checks a folder while it is written, so every read does. One with something wrong is listed as broken, with the
 * reason, and cannot be used.
 */
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import type { BrokenProcess, CreativeKind, CreativeProcess, StyleChangeFile } from './types';

export const STYLE_FILE = 'STYLE.md';
const MAX_FILES = 200;
const MAX_BYTES = 100_000_000;
const MAX_DEPTH = 4;
const MAX_STYLE_NAME = 60;
const MAX_DESCRIPTION = 300;
const MAX_INSTRUCTIONS = 40_000;
const EXCERPT_LENGTH = 260;
const PICTURE = /\.(png|jpe?g|webp|gif)$/i;
const COVER = /\.(png|jpe?g|webp)$/i;

export interface StyleFile {
  /** Relative to the style's folder, with forward slashes. */
  path: string;
  type: 'text' | 'picture' | 'other';
}

export interface Style {
  id: string;
  name: string;
  /** One or two plain sentences for the picker. */
  description: string;
  kind: CreativeKind;
  /** STYLE.md without its head. */
  instructions: string;
  folder: string;
  /** Everything but STYLE.md: texts first, then pictures, then the rest. */
  files: StyleFile[];
  /** One of `files`. */
  cover?: string;
  coverVersion?: number;
  usesBlender: boolean;
}

/* Reading -------------------------------------------------------------------------------------------------- */

/** The `key: value` lines between the first two `---`. Indented lines continue the value above them. */
function readHead(content: string): { fields: Map<string, string>; body: string } {
  const text = content.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const head = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  if (!head) throw new Error(`${STYLE_FILE} must start with name, description and kind between two lines of ---.`);
  const fields = new Map<string, string>();
  const lines = head[1].split('\n');
  for (let at = 0; at < lines.length; at++) {
    const field = /^([A-Za-z][\w-]*)[ \t]*:(.*)$/.exec(lines[at]);
    if (!field) continue;
    const first = field[2].trim();
    const block = /^[>|][+-]?$/.test(first);
    const parts = block ? [] : [first];
    while (at + 1 < lines.length && (/^[ \t]+\S/.test(lines[at + 1]) || (block && !lines[at + 1].trim()))) parts.push(lines[++at].trim());
    const value = parts.join(first.startsWith('|') ? '\n' : ' ').trim();
    fields.set(field[1].toLowerCase(), /^(["']).*\1$/s.test(value) && value.length > 1 ? value.slice(1, -1).trim() : value);
  }
  return { fields, body: text.slice(head[0].length).trim() };
}

/** Hidden files and links are left out, and never copied. */
async function listFiles(folder: string): Promise<string[]> {
  const files: string[] = [];
  let bytes = 0;
  const visit = async (place: string, depth: number): Promise<void> => {
    for (const entry of await readdir(join(folder, place), { withFileTypes: true })) {
      const path = place ? `${place}/${entry.name}` : entry.name;
      if (entry.name.startsWith('.') || (!entry.isDirectory() && !entry.isFile())) continue;
      if (entry.isDirectory()) {
        if (depth >= MAX_DEPTH) throw new Error(`The folder ${path} is too deep. Use at most ${MAX_DEPTH} levels.`);
        await visit(path, depth + 1);
      } else {
        bytes += (await stat(join(folder, path))).size;
        files.push(path);
        if (files.length > MAX_FILES) throw new Error(`A style can hold ${MAX_FILES} files. Keep only what it needs.`);
        if (bytes > MAX_BYTES) throw new Error(`A style can hold ${MAX_BYTES / 1_000_000} MB. Keep only what it needs, and make pictures smaller.`);
      }
    }
  };
  await visit('', 1);
  return files.sort();
}

const typeOf = (path: string): StyleFile['type'] => /\.(md|txt)$/i.test(path) ? 'text' : PICTURE.test(path) ? 'picture' : 'other';
const TYPE_ORDER: readonly StyleFile['type'][] = ['text', 'picture', 'other'];

const isMain = (path: string): boolean => path.toLowerCase() === STYLE_FILE.toLowerCase();

/** What STYLE.md says. Throws a readable error that says what to put right. */
function readMain(content: string): { fields: Map<string, string>; name: string; description: string; kind: CreativeKind; body: string } {
  const { fields, body } = readHead(content);
  const name = (fields.get('name') ?? '').replace(/\s+/g, ' ');
  const description = (fields.get('description') ?? '').replace(/\s+/g, ' ');
  const kind = (fields.get('kind') ?? '').toLowerCase();
  if (!name) throw new Error(`${STYLE_FILE} needs a name.`);
  if (name.length > MAX_STYLE_NAME) throw new Error(`The name in ${STYLE_FILE} is too long. Use at most ${MAX_STYLE_NAME} characters.`);
  if (description.length > MAX_DESCRIPTION) throw new Error(`The description in ${STYLE_FILE} is too long. Use at most ${MAX_DESCRIPTION} characters.`);
  if (kind !== 'thumbnail' && kind !== 'video') throw new Error(`${STYLE_FILE} needs "kind: thumbnail" or "kind: video".`);
  if (!body) throw new Error(`${STYLE_FILE} does not say how to work. Write it below the second line of ---.`);
  if (body.length > MAX_INSTRUCTIONS) {
    throw new Error(`${STYLE_FILE} is too long. Keep it under ${MAX_INSTRUCTIONS} characters and move details to other .md files.`);
  }
  return { fields, name, description, kind, body };
}

/** Throws a readable error that says what to put right. */
async function readStyle(folder: string, id: string): Promise<Style> {
  const files = await listFiles(folder);
  const main = files.find(isMain);
  if (!main) throw new Error(`There is no ${STYLE_FILE} directly in the folder.`);
  const { fields, name, description, kind, body } = readMain(await readFile(join(folder, main), 'utf8'));
  const others = files.filter(path => path !== main);
  const wanted = (fields.get('cover') ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  const cover = others.find(path => path === wanted) ?? others.find(path => path.toLowerCase() === wanted.toLowerCase());
  if (wanted && !cover) throw new Error(`The cover "${wanted}" is not a file in the folder.`);
  if (cover && !COVER.test(cover)) throw new Error('The cover must be a PNG, JPG or WebP picture.');
  const info = cover ? await stat(join(folder, cover)) : undefined;
  const texts = others.filter(path => typeOf(path) === 'text');
  const words = [body, ...await Promise.all(texts.map(path => readFile(join(folder, path), 'utf8')))].join('\n');
  return {
    id,
    name,
    description,
    kind,
    instructions: body,
    folder,
    files: others
      .map(path => ({ path, type: typeOf(path) }))
      .sort((a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type)),
    ...(cover && info ? { cover, coverVersion: Math.round(info.mtimeMs) + info.size } : {}),
    usesBlender: /\bblender\b|\b3D scene\b/i.test(words),
  };
}

/** What the screen gets of a folder that cannot be used: the reason, and as much of its head as can be read. */
async function brokenStyle(folder: string, id: string, error: unknown): Promise<BrokenProcess> {
  const fields = await readFile(join(folder, STYLE_FILE), 'utf8').then(content => readHead(content).fields).catch(() => undefined);
  const kind = fields?.get('kind')?.toLowerCase();
  return {
    id,
    name: fields?.get('name')?.replace(/\s+/g, ' ').slice(0, MAX_STYLE_NAME) || id,
    ...(kind === 'thumbnail' || kind === 'video' ? { kind } : {}),
    problem: (error as NodeJS.ErrnoException)?.syscall
      ? 'A file of the style could not be read.'
      : error instanceof Error ? error.message : String(error),
  };
}

/** What the screen gets. */
export function styleCard(style: Style): CreativeProcess {
  const excerpt = style.instructions
    .replace(/^#+ .*$/gm, '')
    .replace(/^\s*(?:[-*>]|\d+\.)\s+/gm, '')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    id: style.id,
    name: style.name,
    description: style.description,
    kind: style.kind,
    excerpt: (excerpt || style.description).slice(0, EXCERPT_LENGTH),
    usesBlender: style.usesBlender,
    ...(style.coverVersion !== undefined ? { cover: style.coverVersion } : {}),
  };
}

/* Suggested changes ---------------------------------------------------------------------------------------- */

/** As an agent writes it: words that are there exactly once and what replaces them, or a new file. */
export type StyleEdit = { path: string; find: string; replace: string } | { path: string; content: string };

const unixLines = (text: string): string => text.replace(/\r\n?/g, '\n');

/** The path as it is, or would be, in the folder. It comes from an agent, so it may only name a text inside it. */
function textPath(given: string, files: readonly string[]): { path: string; exists: boolean } {
  const path = given.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '');
  const parts = path.split('/');
  if (parts.length > MAX_DEPTH || parts.some(part => !part || part.startsWith('.') || /[. ]$/.test(part) || /[<>:"|?*\u0000-\u001f]/.test(part))) {
    throw new Error(`"${given}" is not a file of the style. Give its path inside the style, such as ${STYLE_FILE}.`);
  }
  if (typeOf(path) !== 'text') throw new Error(`"${given}" cannot be changed this way. Only .md and .txt files can.`);
  const there = files.find(file => file.toLowerCase() === path.toLowerCase());
  return { path: there ?? path, exists: Boolean(there) };
}

/** Where `find` is, which must be one place. */
function onlyPlace(text: string, find: string): number | undefined {
  const at = text.indexOf(find);
  return at >= 0 && text.indexOf(find, at + 1) < 0 ? at : undefined;
}

/* Writing -------------------------------------------------------------------------------------------------- */

const erase = (path: string): Promise<void> => rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });

/** Windows refuses for a moment while something else has a file of the folder open. */
async function move(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { return await rename(from, to); }
    catch (error) {
      if (attempt >= 6) throw error;
      await new Promise(done => setTimeout(done, 30 * (attempt + 1)));
    }
  }
}

/** Copies only what belongs to the style: no hidden files, no links. */
async function copyFiles(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const path of await listFiles(from)) {
    await mkdir(dirname(join(to, path)), { recursive: true });
    await copyFile(join(from, path), join(to, path));
  }
}

export interface Shelf {
  /** Every style that can be used, by name. */
  styles: Style[];
  /** Folders that cannot be used until what is wrong with them is put right. */
  broken: BrokenProcess[];
}

export class StyleShelf {
  private readonly root: string;
  /** One thing at a time, so nothing reads a style while it is being replaced. */
  private tail: Promise<unknown> = Promise.resolve();
  /** What was found out about each cover, by file. */
  private readonly covers = new Map<string, { version: number; problem?: string }>();

  public constructor(
    root: string,
    /** Throws a readable error when a file is not a picture. */
    private readonly checkPicture: (file: string) => Promise<unknown>,
    private readonly log: (line: string) => void,
  ) {
    this.root = resolve(root);
  }

  public list(): Promise<Shelf> {
    return this.queue(() => this.read());
  }

  /** Copies a style to a folder that is not there yet. */
  public copy(id: string, target: string): Promise<Style> {
    return this.queue(async () => {
      const style = await this.find(id);
      if (await stat(target).then(() => true, () => false)) throw new Error(`There already is a folder at ${target}. Work in that one, or move it away first.`);
      await copyFiles(style.folder, target);
      return { ...style, folder: target };
    });
  }

  /** What these edits would do to a style as it is now, in whole lines. Writes nothing. */
  public plan(id: string, edits: readonly StyleEdit[]): Promise<{ style: Style; files: StyleChangeFile[] }> {
    return this.queue(async () => {
      const style = await this.find(id);
      const known = await listFiles(style.folder);
      const texts = new Map<string, string>();
      const files = new Map<string, StyleChangeFile>();
      for (const edit of edits) {
        const { path, exists } = textPath(edit.path, known);
        if ('content' in edit) {
          if (exists || files.has(path)) throw new Error(`There already is a file ${path}. Change it with "find" and "replace".`);
          files.set(path, { path, added: true, edits: [{ before: '', after: unixLines(edit.content) }] });
          continue;
        }
        if (!exists) throw new Error(`There is no file ${path} in the style. Give "content" to add one.`);
        const text = texts.get(path) ?? unixLines(await readFile(join(style.folder, path), 'utf8'));
        const find = unixLines(edit.find);
        const at = onlyPlace(text, find);
        if (at === undefined) {
          throw new Error(text.includes(find)
            ? `"find" is in ${path} more than once. Give more of the words around it.`
            : `"find" is not in ${path} word for word. The style may have changed since you read it. It is at ${join(style.folder, path)}.`);
        }
        const start = at === 0 ? 0 : text.lastIndexOf('\n', at - 1) + 1;
        const lineEnd = text.indexOf('\n', at + find.length);
        const end = lineEnd < 0 ? text.length : lineEnd;
        const before = text.slice(start, end);
        const after = text.slice(start, at) + unixLines(edit.replace) + text.slice(at + find.length, end);
        if (before === after) throw new Error(`A change of ${path} leaves it as it is.`);
        texts.set(path, text.slice(0, start) + after + text.slice(end));
        const file = files.get(path) ?? { path, edits: [] };
        file.edits.push({ before, after });
        files.set(path, file);
      }
      for (const [path, text] of texts) if (isMain(path)) readMain(text);
      return { style, files: [...files.values()] };
    });
  }

  /** Writes a planned change, all of it or nothing. Other changes may have come first, as long as its lines are still there. */
  public apply(id: string, files: readonly StyleChangeFile[]): Promise<void> {
    return this.queue(async () => {
      const style = await this.find(id);
      const known = await listFiles(style.folder);
      const writes: { path: string; file: string; before?: string; after: string }[] = [];
      for (const change of files) {
        const { path, exists } = textPath(change.path, known);
        const file = join(style.folder, path);
        if (change.added) {
          if (exists) throw new Error(`The style now has a file ${path} of its own, so this change no longer fits.`);
          writes.push({ path, file, after: change.edits.map(edit => edit.after).join('\n') });
          continue;
        }
        const before = exists ? await readFile(file, 'utf8') : '';
        let text = unixLines(before);
        for (const edit of change.edits) {
          const at = edit.before ? onlyPlace(text, edit.before) : undefined;
          if (at === undefined) throw new Error('The style was changed since this was suggested, so it no longer fits.');
          text = text.slice(0, at) + edit.after + text.slice(at + edit.before.length);
        }
        writes.push({ path, file, before, after: before.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text });
      }
      const done: typeof writes = [];
      try {
        for (const write of writes) {
          await mkdir(dirname(write.file), { recursive: true });
          done.push(write);
          await writeFile(write.file, write.after, write.before === undefined ? { flag: 'wx' } : {});
        }
        const { files: now } = await readStyle(style.folder, id);
        const missing = writes.find(({ path }) => !isMain(path) && !now.some(item => item.path === path));
        if (missing) throw new Error(`${missing.path} could not be added to the style.`);
      } catch (error) {
        for (const { file, before } of done) {
          await (before === undefined ? rm(file, { force: true }) : writeFile(file, before))
            .catch(problem => this.log(`Could not put back ${file}: ${(problem as Error).message}`));
        }
        throw error;
      }
    });
  }

  public remove(id: string): Promise<void> {
    return this.queue(async () => {
      // Broken ones too: removing it is one way to be rid of the problem.
      const name = (await this.folders()).find(item => item === id);
      if (!name) throw new Error('There is no such style.');
      const folder = join(this.root, name);
      // Out of sight at once, so a file that is in use cannot leave half a style behind.
      const aside = join(this.root, `.old-${randomUUID()}`);
      await move(folder, aside);
      await erase(aside).catch(error => this.log(`Could not delete ${aside}: ${(error as Error).message}`));
    });
  }

  /** The picture file of a style's cover. */
  public cover(id: string): Promise<string> {
    return this.queue(async () => {
      const style = await this.find(id);
      if (!style.cover) throw new Error('This style has no cover.');
      return join(style.folder, style.cover);
    });
  }

  /** The id comes from outside, so it is only compared with what is there and never made into a path. */
  private async find(id: string): Promise<Style> {
    const style = (await this.read()).styles.find(item => item.id === id);
    if (!style) throw new Error('There is no such style.');
    return style;
  }

  private async folders(): Promise<string[]> {
    const entries = await readdir(this.root, { withFileTypes: true }).catch(() => []);
    return entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name);
  }

  private async read(): Promise<Shelf> {
    const shelf: Shelf = { styles: [], broken: [] };
    await Promise.all((await this.folders()).map(async id => {
      const folder = join(this.root, id);
      try {
        const style = await readStyle(folder, id);
        await this.checkCover(style);
        shelf.styles.push(style);
      } catch (error) {
        shelf.broken.push(await brokenStyle(folder, id, error));
      }
    }));
    const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name);
    shelf.styles.sort(byName);
    shelf.broken.sort(byName);
    return shelf;
  }

  /** Opens a cover only when it is new or was changed, because styles are read often. */
  private async checkCover(style: Style): Promise<void> {
    if (!style.cover || style.coverVersion === undefined) return;
    const file = join(style.folder, style.cover);
    let known = this.covers.get(file);
    if (known?.version !== style.coverVersion) {
      const problem = await this.checkPicture(file).then(() => undefined, error => (
        `The cover "${style.cover}" cannot be used. ${(error as Error).message}`
      ));
      known = { version: style.coverVersion, problem };
      this.covers.set(file, known);
    }
    if (known.problem) throw new Error(known.problem);
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work);
    this.tail = result.catch(() => {});
    return result;
  }
}

/** For the picture the screen asks for: covers are sent as JPG, except those that may be transparent. */
export const coverExtension = (file: string): 'png' | 'jpg' => /^\.jpe?g$/i.test(extname(file)) ? 'jpg' : 'png';
