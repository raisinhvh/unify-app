import { createHash } from 'node:crypto';
import { existsSync, promises as fs, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Memory: the user's knowledge vaults (Markdown notes, conventions, scripts), presented to agents as ordinary
 * folders that every runtime can search, read and edit with its own tools.
 *
 * Global memory lives in `unifyHome()/memory`. Legacy working-copy copies are migrated once into the vault.
 * Unify's review skips .unify/, so these edits are not proposals.
 * The project's memory (REPO_MEMORY_DIR) is ordinary project content and is reviewed like code.
 */
export const GLOBAL_MEMORY_DIR = '.unify/global-memory';
/** The project's own memory, ordinary project content. */
export const REPO_MEMORY_DIR = '.unify/memory';
const MANIFEST = '.unify/global-memory.json';
const SKIP = new Set(['.git', '.obsidian', '.trash', 'node_modules', '.DS_Store', 'Thumbs.db']);
export const MAX_MEMORY_FILES = 5000;
export const MAX_MEMORY_BYTES = 50 * 1024 * 1024;
const INDEX_FILES = ['INDEX.md', 'index.md', 'README.md', 'Home.md', '_index.md'];

/** Where global memory lives on this PC: beside Unify's global rules and skills. */
export function globalMemoryFolder(unifyHome: string): string {
  return join(unifyHome, 'memory');
}

/** Set by the host when reading the memory preference; shared by runtime argument builders and batch tools. */
let activeVault: string | undefined;
export function setActiveGlobalMemory(root: string | undefined): void { activeVault = root; }
export function activeGlobalMemory(): string | undefined { return activeVault; }

/** Whether a path lies in project memory, a legacy copy, or the absolute vault. */
export function isMemoryPath(rel: string, globalRoot = activeGlobalMemory()): boolean {
  const path = rel.replaceAll('\\', '/').replace(/^\.\//, '');
  if (isAbsolute(rel) && globalRoot) {
    const within = relative(resolve(globalRoot), resolve(rel));
    return !within || (within !== '..' && !within.startsWith(`..${sep}`) && !isAbsolute(within));
  }
  return [GLOBAL_MEMORY_DIR, REPO_MEMORY_DIR].some(root => path === root || path.startsWith(`${root}/`));
}

const isDir = (path: string): boolean => { try { return statSync(path).isDirectory(); } catch { return false; } };

/**
 * The memory section of the agent's instructions: where memory is and what is worth saving. Empty when memory is
 * off, or when there is neither global memory nor project memory, so it costs nothing then.
 */
export function memoryInstructions(cwd: string, enabled: boolean, globalRoot?: string): string {
  const start = (path: string): string => {
    const index = INDEX_FILES.find(name => existsSync(join(path, name)));
    return index ? ` (start at ${index})` : '';
  };
  if (!enabled) return '';
  const global = !!globalRoot && isDir(globalRoot);
  const repo = isDir(join(cwd, REPO_MEMORY_DIR));
  if (!global && !repo) return '';
  const places = [
    global ? `Global, shared by every project: ${globalRoot!.replaceAll('\\', '/')}/${start(globalRoot!) }.` : '',
    `This project: ${REPO_MEMORY_DIR}/${repo ? start(join(cwd, REPO_MEMORY_DIR)) : ' (create it when needed)'}.`,
  ].filter(Boolean).join(' ');
  return [
    `Memory: the user's notes, conventions and reusable code ([[name]] links a note). ${places} Check it with your usual search when a task may touch what it covers${global ? '; project notes override global ones' : ''}.`,
    'Save only what helps a future task: reusable code, conventions, and decisions with the reason. Skip details that only matter to the current task. '
      + `${global ? 'Cross-project goes global; project-specific goes in the project. ' : ''}`
      + 'Update an existing note rather than adding a near-duplicate, and keep notes short.',
  ].join('\n');
}

interface Entry { hash: string; gSize?: number; gTime?: number; cSize?: number; cTime?: number }
interface Manifest { root: string; files: Record<string, Entry> }
export interface MemorySync { pulled: number; saved: string[]; conflicts: string[]; skipped?: string }
type Listing = Map<string, { size: number; time: number }>;

async function list(root: string): Promise<Listing> {
  const files: Listing = new Map();
  let bytes = 0;
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
    for (const entry of entries) {
      if (SKIP.has(entry.name) || entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { await walk(full); continue; }
      if (!entry.isFile()) continue;
      const info = await fs.stat(full);
      bytes += info.size;
      files.set(relative(root, full).split(sep).join('/'), { size: info.size, time: info.mtimeMs });
      if (files.size > MAX_MEMORY_FILES) throw new Error(`more than ${MAX_MEMORY_FILES} files`);
      if (bytes > MAX_MEMORY_BYTES) throw new Error(`more than ${MAX_MEMORY_BYTES / 1024 / 1024} MB`);
    }
  };
  await walk(root);
  return files;
}

const digest = async (path: string): Promise<string> => createHash('sha256').update(await fs.readFile(path)).digest('hex');

async function copy(from: string, to: string): Promise<void> {
  await fs.mkdir(dirname(to), { recursive: true });
  await fs.copyFile(from, to);
}

/** "notes/a.md" becomes "notes/a (conflict 2026-11-04 1530).md". */
export function conflictName(rel: string, now = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}${pad(now.getMinutes())}`;
  const ext = extname(rel);
  const dir = dirname(rel);
  const name = `${basename(rel, ext)} (conflict ${stamp})${ext}`;
  return dir === '.' ? name : `${dir}/${name}`;
}

/** Whether a sync has anything to do: a global vault is set, or a copy from an earlier one is left to remove. */
export function memorySyncNeeded(globalRoot: string | undefined, cwd: string): boolean {
  return existsSync(join(cwd, GLOBAL_MEMORY_DIR)) || existsSync(join(cwd, MANIFEST));
}

/** Reconcile any legacy copy once, then remove it only after a successful sync. */
export async function migrateGlobalMemory(globalRoot: string | undefined, cwd: string): Promise<MemorySync> {
  if (!memorySyncNeeded(globalRoot, cwd)) return { pulled: 0, saved: [], conflicts: [] };
  // A manifest without its copy is not evidence of deletions; never propagate it to the vault.
  if (!existsSync(join(cwd, GLOBAL_MEMORY_DIR))) {
    await fs.rm(join(cwd, MANIFEST), { force: true });
    return { pulled: 0, saved: [], conflicts: [] };
  }
  if (globalRoot && existsSync(join(cwd, MANIFEST))) {
    try {
      const previous = JSON.parse(await fs.readFile(join(cwd, MANIFEST), 'utf8')) as Manifest;
      if (previous.root !== globalRoot) return { pulled: 0, saved: [], conflicts: [], skipped: 'legacy copy belongs to another vault' };
    } catch { /* sync will preserve untracked copy files as conflicts */ }
  }
  const result = await syncGlobalMemory(globalRoot, cwd);
  if (result.skipped) return result;
  await fs.rm(join(cwd, GLOBAL_MEMORY_DIR), { recursive: true, force: true });
  await fs.rm(join(cwd, MANIFEST), { force: true });
  return result;
}

/** Keeps the copy's files out of git when the working copy is the user's real repository. */
async function excludeFromGit(cwd: string): Promise<void> {
  const file = join(cwd, '.git', 'info', 'exclude');
  if (!existsSync(dirname(file))) return;
  const text = await fs.readFile(file, 'utf8').catch(() => '');
  const missing = [`/${GLOBAL_MEMORY_DIR}/`, `/${MANIFEST}`].filter(line => !text.split(/\r?\n/).includes(line));
  if (missing.length) await fs.appendFile(file, `${text && !text.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`);
}

/**
 * Reconciles the global vault with its copy in the working copy. A file changed on one side since the last sync is
 * carried to the other side (including deletions). When both sides changed it, the vault's version wins in the copy
 * and the agent's version is saved in the vault next to it as a conflict copy, so nothing is lost.
 */
export async function syncGlobalMemory(globalRoot: string | undefined, cwd: string): Promise<MemorySync> {
  const result: MemorySync = { pulled: 0, saved: [], conflicts: [] };
  const copyRoot = join(cwd, GLOBAL_MEMORY_DIR);
  const manifestPath = join(cwd, MANIFEST);
  if (!globalRoot) {
    // Nothing to do on most turns: memory is off and no copy is left over.
    if (!existsSync(copyRoot) && !existsSync(manifestPath)) return result;
    // Memory was turned off: remove the copy so agents do not read stale notes.
    await fs.rm(copyRoot, { recursive: true, force: true });
    await fs.rm(manifestPath, { force: true });
    return result;
  }
  if (!isDir(globalRoot)) return { ...result, skipped: `${globalRoot} is not a folder` };
  const rel = relative(globalRoot, cwd);
  if (!rel || (!rel.startsWith('..') && !isAbsolute(rel))) return { ...result, skipped: 'the memory folder contains this workspace' };
  let manifest: Manifest = { root: globalRoot, files: {} };
  try {
    const saved = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as Manifest;
    if (saved.root === globalRoot && saved.files && typeof saved.files === 'object') manifest = saved;
    else await fs.rm(copyRoot, { recursive: true, force: true });
  } catch { /* first sync */ }
  let vault: Listing, copied: Listing;
  try { [vault, copied] = await Promise.all([list(globalRoot), list(copyRoot)]); }
  catch (error) { return { ...result, skipped: `the memory folder has ${error instanceof Error ? error.message : String(error)}` }; }
  const files: Record<string, Entry> = {};
  for (const path of new Set([...vault.keys(), ...copied.keys(), ...Object.keys(manifest.files)])) {
    const known = manifest.files[path];
    const g = vault.get(path), c = copied.get(path);
    const gAt = join(globalRoot, ...path.split('/')), cAt = join(copyRoot, ...path.split('/'));
    // Unchanged size and time since the last sync means unchanged content, so most files are not read at all.
    const gHash = g ? (known && known.gSize === g.size && known.gTime === g.time ? known.hash : await digest(gAt)) : null;
    const cHash = c ? (known && known.cSize === c.size && known.cTime === c.time ? known.hash : await digest(cAt)) : null;
    const base = known?.hash ?? null;
    let hash: string | null;
    if (gHash === cHash) hash = gHash;
    else if (cHash === base) {
      if (gHash === null) await fs.rm(cAt, { force: true }); else await copy(gAt, cAt);
      result.pulled += 1;
      hash = gHash;
    } else if (gHash === base) {
      if (cHash === null) await fs.rm(gAt, { force: true }); else await copy(cAt, gAt);
      result.saved.push(path);
      hash = cHash;
    } else {
      if (cHash !== null) {
        const name = conflictName(path);
        await copy(cAt, join(globalRoot, ...name.split('/')));
        result.conflicts.push(name);
      }
      if (gHash === null) await fs.rm(cAt, { force: true }); else await copy(gAt, cAt);
      hash = gHash;
    }
    if (hash === null) continue;
    const [gStat, cStat] = await Promise.all([fs.stat(gAt).catch(() => undefined), fs.stat(cAt).catch(() => undefined)]);
    files[path] = { hash, gSize: gStat?.size, gTime: gStat?.mtimeMs, cSize: cStat?.size, cTime: cStat?.mtimeMs };
  }
  // Conflict copies were written to the vault this round; the next sync brings them into the copy.
  await fs.mkdir(copyRoot, { recursive: true });
  await fs.writeFile(manifestPath, JSON.stringify({ root: globalRoot, files } satisfies Manifest));
  await excludeFromGit(cwd).catch(() => undefined);
  return result;
}
