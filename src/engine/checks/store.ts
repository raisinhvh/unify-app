/**
 * Check files and everything Unify remembers about them. Definitions live in the project or the Unify home; trust,
 * pauses, remembered failures, skips and run history live only in the home, so a cloned project cannot bring them.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { unifyHome } from '../unify/settings';
import { placeholderQuoted } from './match';
import { CHECK_LIMITS, type CheckDefinition, type CheckRunRecord, type CheckScope } from './types';

export interface CheckFile {
  /** `${scope}:${slug}` */
  id: string;
  scope: CheckScope;
  slug: string;
  path: string;
  /** Missing when the file is invalid. */
  definition?: CheckDefinition;
  error?: string;
  /** Of the text the definition was read from, so what is trusted is what runs. */
  hash: string;
  updatedAt?: number;
}

export interface CheckMemory {
  paused?: boolean;
  /** Remembered failure and pause count per folder the check ran in. */
  folders?: Record<string, { known?: string; streak: number }>;
  /** Chats that skip it for good, with the agent's reason. */
  chatSkips?: Record<string, string>;
}

const SLUG = /^[a-z0-9][a-z0-9._-]*$/i;
const KNOWN_KEYS = ['name', 'description', 'when', 'ignore', 'command', 'cwd', 'timeoutSeconds', 'maxFixes', 'enabled'];

export const pathKey = (path: string): string => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);

export const checkRoot = (scope: CheckScope, project?: string): string | undefined =>
  scope === 'global' ? join(unifyHome(), 'checks') : project ? join(project, '.unify', 'checks') : undefined;

const stateFile = (...parts: string[]): string => join(unifyHome(), 'check-state', ...parts);
const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex');

function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, text);
  try { renameSync(temporary, path); }
  catch (error) { rmSync(temporary, { force: true }); throw error; }
}

function readJson(path: string): unknown {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch { return undefined; }
}

function readRecord<T>(path: string): Record<string, T> {
  const value = readJson(path);
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, T> : {};
}

function globList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error(`"${field}" must be a list of file patterns.`);
  return (value as string[]).map(item => item.trim().replaceAll('\\', '/').replace(/^\.\//, '')).filter(Boolean);
}

function clamp(value: unknown, field: string, least: number, most: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`"${field}" must be a number.`);
  return Math.min(most, Math.max(least, Math.round(value)));
}

/** The definition with tidied values and unknown keys kept. Throws a message a person can act on. */
export function validateDefinition(raw: unknown): CheckDefinition {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('A check is a JSON object.');
  const input = raw as Record<string, unknown>;
  const text = (field: string): string => {
    const value = input[field];
    if (value !== undefined && typeof value !== 'string') throw new Error(`"${field}" must be text.`);
    return String(value ?? '').trim();
  };
  const name = text('name');
  if (!name) throw new Error('The check needs a "name".');
  const when = globList(input.when, 'when');
  if (!when.length) throw new Error('"when" needs at least one file pattern, e.g. "src/**/*.ts".');
  const command = text('command');
  if (!command) throw new Error('The check needs a "command".');
  if (/[\r\n]/.test(command)) throw new Error('"command" must be a single line; put longer logic in a script file.');
  if (placeholderQuoted(command)) throw new Error('Remove the quotes around {files}: every file name is already quoted.');
  const definition = { ...input, name, when, command } as unknown as CheckDefinition;
  const description = text('description');
  if (description) definition.description = description;
  else delete definition.description;
  if (input.ignore !== undefined) definition.ignore = globList(input.ignore, 'ignore');
  const cwd = text('cwd').replaceAll('\\', '/');
  if (cwd) {
    const normal = posix.normalize(cwd);
    if (/^([a-z]:|\/)/i.test(cwd) || normal === '..' || normal.startsWith('../')) throw new Error('"cwd" must be a folder inside the project.');
    definition.cwd = normal;
  } else delete definition.cwd;
  if (input.timeoutSeconds !== undefined) definition.timeoutSeconds = clamp(input.timeoutSeconds, 'timeoutSeconds', 1, CHECK_LIMITS.timeoutSecondsCap);
  if (input.maxFixes !== undefined) definition.maxFixes = clamp(input.maxFixes, 'maxFixes', 0, CHECK_LIMITS.maxFixesCap);
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new Error('"enabled" must be true or false.');
  return definition;
}

function readCheck(scope: CheckScope, path: string): CheckFile {
  const slug = basename(path).replace(/\.json$/i, '');
  const check: CheckFile = { id: `${scope}:${slug}`, scope, slug, path, hash: '' };
  try {
    check.updatedAt = statSync(path).mtimeMs;
    const text = readFileSync(path, 'utf8');
    check.hash = hashOf(text);
    let raw: unknown;
    try { raw = JSON.parse(text.replace(/^﻿/, '')); }
    catch (error) { throw new Error(`Not valid JSON: ${(error as Error).message}`); }
    check.definition = validateDefinition(raw);
  } catch (error) {
    check.error = (error as Error).message;
  }
  return check;
}

/** Project checks first, then global ones. */
export function listChecks(project?: string): CheckFile[] {
  const checks: CheckFile[] = [];
  const seen = new Set<string>();
  for (const scope of ['project', 'global'] as const) {
    const root = checkRoot(scope, project);
    if (!root || seen.has(pathKey(root))) continue;
    seen.add(pathKey(root));
    let names: string[];
    try { names = readdirSync(root); }
    catch { continue; }
    for (const name of names.sort()) {
      if (/\.json$/i.test(name) && SLUG.test(name.slice(0, -5))) checks.push(readCheck(scope, join(root, name)));
    }
  }
  return checks;
}

/** By id, else by slug or name. */
export function findCheck(project: string | undefined, reference: string): CheckFile | undefined {
  const checks = listChecks(project);
  const wanted = reference.trim().toLowerCase();
  return checks.find(check => check.id.toLowerCase() === wanted)
    ?? checks.find(check => check.slug.toLowerCase() === wanted || check.definition?.name.toLowerCase() === wanted);
}

interface Trust { hash: string; createdBy?: string; at: number }

const trustFile = (): string => stateFile('trust.json');

/** The allowance of exactly the text that was read; a file changed since has none. */
export function trustOf(check: CheckFile): Trust | undefined {
  const entry = readRecord<Trust>(trustFile())[pathKey(check.path)];
  return entry && check.hash && entry.hash === check.hash ? entry : undefined;
}

/** Allows the file as it is on disk now. */
export function trustCheck(path: string, createdBy?: string): void {
  const all = readRecord<Trust>(trustFile());
  const by = createdBy ?? all[pathKey(path)]?.createdBy;
  all[pathKey(path)] = { hash: hashOf(readFileSync(path, 'utf8')), ...(by ? { createdBy: by } : {}), at: Date.now() };
  writeAtomic(trustFile(), JSON.stringify(all, null, 2));
}

export interface WriteCheck {
  scope: CheckScope;
  project?: string;
  /** The check being replaced; none creates a new file. */
  id?: string;
  definition: unknown;
  /** Who is allowing it by writing it. Without one the file is written but not trusted. */
  createdBy?: string;
}

/** Writes a check, keeping the keys of the old file that Unify does not know. A changed scope moves the file. */
export function writeCheck(input: WriteCheck): CheckFile {
  const definition = validateDefinition(input.definition);
  const root = checkRoot(input.scope, input.project);
  if (!root) throw new Error('A project check needs a project folder; save it as a global check instead.');
  const old = input.id ? listChecks(input.project).find(check => check.id === input.id) : undefined;
  if (input.id && !old) throw new Error(`There is no check "${input.id}".`);
  const stem = old?.slug
    ?? (definition.name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|-+$/g, '').slice(0, 60) || 'check');
  const taken = new Set(listChecks(input.project).filter(check => check.scope === input.scope && check.id !== old?.id).map(check => check.slug.toLowerCase()));
  let slug = stem;
  for (let n = 2; taken.has(slug.toLowerCase()); n++) slug = `${stem}-${n}`;
  const path = join(root, `${slug}.json`);
  const kept = old ? readRecord<unknown>(old.path) : {};
  for (const key of KNOWN_KEYS) delete kept[key];
  const trustedBefore = old ? trustOf(old) : undefined;
  writeAtomic(path, `${JSON.stringify({ ...kept, ...definition }, null, 2)}\n`);
  if (input.createdBy) trustCheck(path, trustedBefore?.createdBy ?? input.createdBy);
  if (old && pathKey(old.path) !== pathKey(path)) removeCheck(old);
  return readCheck(input.scope, path);
}

export function removeCheck(check: CheckFile): void {
  rmSync(check.path, { force: true });
  const all = readRecord<Trust>(trustFile());
  if (delete all[pathKey(check.path)]) writeAtomic(trustFile(), JSON.stringify(all, null, 2));
  updateMemory(check, memory => { delete memory.paused; delete memory.folders; delete memory.chatSkips; });
  rmSync(runsFile(check), { force: true });
}

const memoryFile = (): string => stateFile('state.json');

export function checkMemory(check: CheckFile): CheckMemory {
  return readRecord<CheckMemory>(memoryFile())[pathKey(check.path)] ?? {};
}

export function updateMemory(check: CheckFile, change: (memory: CheckMemory) => void): void {
  const all = readRecord<CheckMemory>(memoryFile());
  const key = pathKey(check.path);
  const memory = all[key] && typeof all[key] === 'object' ? all[key] : {};
  const before = JSON.stringify(all[key]);
  change(memory);
  if (Object.values(memory).some(value => value !== undefined && value !== false)) all[key] = memory;
  else delete all[key];
  if (JSON.stringify(all[key]) !== before) writeAtomic(memoryFile(), JSON.stringify(all, null, 2));
}

const runsFile = (check: CheckFile): string => stateFile('runs', `${createHash('sha1').update(pathKey(check.path)).digest('hex')}.json`);

/** Newest first. */
export function readRuns(check: CheckFile): CheckRunRecord[] {
  const runs = readJson(runsFile(check));
  return Array.isArray(runs) ? (runs as CheckRunRecord[]).filter(run => run && typeof run === 'object').reverse() : [];
}

export function appendRun(check: CheckFile, run: CheckRunRecord): void {
  const runs = [...readRuns(check).reverse(), run].slice(-CHECK_LIMITS.history);
  writeAtomic(runsFile(check), JSON.stringify(runs));
}
