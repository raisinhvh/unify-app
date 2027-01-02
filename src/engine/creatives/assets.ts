/** Project files a brief or a note can @mention. Nothing outside the project folder is ever listed or resolved. */
import type { Dirent } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { CreativeAsset, CreativeAssetKind } from './types';

const KINDS: Record<CreativeAssetKind, readonly string[]> = {
  model: ['fbx', 'obj', 'gltf', 'glb', 'stl', 'ply', 'usd', 'usda', 'usdc', 'usdz', 'blend'],
  image: ['png', 'jpg', 'jpeg', 'webp'],
  audio: ['mp3', 'wav', 'ogg', 'flac'],
  video: ['mp4', 'mov', 'webm'],
  animation: ['bvh'],
};
const BY_EXTENSION = new Map<string, CreativeAssetKind>(Object.entries(KINDS).flatMap(([kind, list]) => list.map(ext => [`.${ext}`, kind as CreativeAssetKind] as const)));
const SKIPPED = new Set(['node_modules', 'dist', 'build', '__pycache__']);

const MAX_FILES = 40_000;
const MAX_DEPTH = 10;
const MAX_WALK_MS = 4000;
const CACHE_MS = 30_000;
const MAX_MENTIONS = 20;

const cache = new Map<string, { at: number; assets: Promise<CreativeAsset[]> }>();

function kindOf(path: string): CreativeAssetKind | undefined {
  const kind = BY_EXTENSION.get(extname(path).toLowerCase());
  return kind === 'model' && /\.fbx$/i.test(path) && /anim/i.test(path) ? 'animation' : kind;
}

/** Hidden folders are caches, except .unify, whose chats are only temporary files. */
function skipped(name: string, parent: string): boolean {
  if (SKIPPED.has(name)) return true;
  if (parent === '.unify' && name === 'chats') return true;
  return name.startsWith('.') && name !== '.unify';
}

async function walk(root: string): Promise<CreativeAsset[]> {
  const assets: CreativeAsset[] = [];
  const deadline = Date.now() + MAX_WALK_MS;
  const folders: { path: string; depth: number }[] = [{ path: '', depth: 0 }];
  let visited = 0;
  // Breadth first, so a limit cuts off the deepest files rather than a whole branch.
  for (let next = 0; next < folders.length && visited < MAX_FILES && Date.now() < deadline; next++) {
    const folder = folders[next];
    let entries: Dirent[];
    try { entries = await readdir(join(root, folder.path), { withFileTypes: true }); }
    catch { continue; }
    for (const entry of entries) {
      if (++visited > MAX_FILES) break;
      // Links (and Windows junctions) could lead out of the project.
      if (entry.isSymbolicLink()) continue;
      const path = folder.path ? `${folder.path}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (folder.depth < MAX_DEPTH && !skipped(entry.name, basename(folder.path))) folders.push({ path, depth: folder.depth + 1 });
        continue;
      }
      const kind = kindOf(path);
      if (kind) assets.push({ path, name: entry.name, kind });
    }
  }
  return assets;
}

function index(projectFolder: string): Promise<CreativeAsset[]> {
  const root = resolve(projectFolder);
  const known = cache.get(root);
  if (known && Date.now() - known.at < CACHE_MS) return known.assets;
  const assets = walk(root);
  cache.set(root, { at: Date.now(), assets });
  return assets;
}

/** Name starts with, then name contains, then path contains; shorter paths first. */
export async function findAssets(projectFolder: string, query: string, limit = 30): Promise<CreativeAsset[]> {
  const wanted = query.replace(/^@/, '').replaceAll('"', '').replaceAll('\\', '/').toLowerCase();
  const rank = (asset: CreativeAsset): number => {
    const name = asset.name.toLowerCase();
    if (name.startsWith(wanted)) return 0;
    if (name.includes(wanted)) return 1;
    return asset.path.toLowerCase().includes(wanted) ? 2 : 3;
  };
  return (await index(projectFolder))
    .map(asset => ({ asset, rank: rank(asset) }))
    .filter(found => found.rank < 3)
    .sort((a, b) => a.rank - b.rank || a.asset.path.length - b.asset.path.length || a.asset.path.localeCompare(b.asset.path))
    .slice(0, limit)
    .map(found => found.asset);
}

function within(root: string, path: string): boolean {
  const inside = relative(root, path);
  return inside !== '' && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
}

/** The absolute path when `mention` names a file that really is inside the project. */
async function projectFile(root: string, mention: string): Promise<string | undefined> {
  const path = resolve(root, mention);
  if (!within(root, path)) return undefined;
  try {
    if (!(await stat(path)).isFile()) return undefined;
    return within(await realpath(root), await realpath(path)) ? path : undefined;
  } catch { return undefined; }
}

/** What may be meant by the text after an @, longest first: sentence punctuation can trail a path. */
function candidates(token: string): string[] {
  const found = [token];
  for (let end = token.length - 1; end > 0; end--) {
    if (/[.,;:!?)\]}'"]/.test(token[end])) found.push(token.slice(0, end));
  }
  return found;
}

async function byName(root: string, name: string): Promise<string | undefined> {
  if (/[\\/]/.test(name)) return undefined;
  const wanted = name.toLowerCase();
  const matches = (await index(root)).filter(asset => {
    const full = asset.name.toLowerCase();
    return full === wanted || full.slice(0, -extname(full).length) === wanted;
  });
  return matches.length === 1 ? projectFile(root, matches[0].path) : undefined;
}

export async function resolveMentions(text: string, projectFolder: string): Promise<{ mention: string; path: string }[]> {
  const root = resolve(projectFolder);
  const found = new Map<string, { mention: string; path: string }>();
  // The @ must start a word, so e-mail addresses are left alone.
  const mentions = [...text.matchAll(/(?<=^|[\s([{,])@(?:"([^"\n]+)"|([^\s"]+))/g)].slice(0, MAX_MENTIONS);
  for (const match of mentions) {
    for (const mention of match[1] ? [match[1]] : candidates(match[2])) {
      const path = await projectFile(root, mention) ?? await byName(root, mention);
      if (!path) continue;
      if (!found.has(path)) found.set(path, { mention, path });
      break;
    }
  }
  return [...found.values()];
}
