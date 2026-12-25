/**
 * The live side of interface pages (docs/contracts/interface-pages.md, "Data in the engine"): answers when a page
 * opens, refreshes its sources, applies table edits, and watches its table and custom block files.
 *
 * Runs only start from `interfaceRefresh`: the renderer decides when a page is due, because it knows the chosen filters
 * and whether anyone is looking. There is no close message, so a page stays watched until its definition is gone, the
 * app closes, or `MAX_WATCHED` other pages were used after it. Watching costs one stat per file every 2 seconds.
 */
import { lstat, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Host as ExtensionHost } from '../extension';
import type { ProjectInterface, SidebarWebviewMessage } from '../sidebar/view';
import {
  filterValues,
  type InterfacePage,
  type PageSource,
  type PageSourceState,
  type TableSource,
} from '../unify/interfacePage';
import { loadSaved } from './interfaceDataStore';
import { activeSources, cancelSource, disposeSourceRuns, runPageSource, sourceKey } from './interfaceRuns';
import { projectInterfaces } from './interfaces';
import { applyTable, readTable, tableFile } from './interfaceTables';

type Message<Type extends SidebarWebviewMessage['type']> = Extract<SidebarWebviewMessage, { type: Type }>;

interface OpenPage {
  host: ExtensionHost;
  project: string;
  id: string;
  page: InterfacePage;
  states: Map<string, PageSourceState>;
  /** What each watched file looked like when it was last read: by source id, and `block:<id>` for custom blocks. */
  signatures: Map<string, string>;
  scanning: boolean;
}

const POLL_MS = 2000;
const MAX_WATCHED = 12;
const MAX_BLOCK_BYTES = 512 * 1024;
const blockFileName = /^[a-zA-Z0-9][a-zA-Z0-9_-]*\.html$/;

/** Oldest use first. */
const openPages = new Map<string, OpenPage>();
let poll: ReturnType<typeof setInterval> | undefined;

const pageKey = (project: string, id: string): string => `${project}\n${id}`;
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const isWatched = (entry: OpenPage): boolean => openPages.get(pageKey(entry.project, entry.id)) === entry;

function findPage(host: ExtensionHost, project: string, id: string): ProjectInterface | undefined {
  return projectInterfaces(project, host).find(item => item.interfaceId === id && !item.stale && item.page);
}

/* ---------- Reading ---------- */

async function readTableState(project: string, source: TableSource): Promise<PageSourceState> {
  try {
    return {
      sourceId: source.id,
      state: 'idle',
      rows: await readTable(project, source),
      fetchedAt: Date.now(),
    };
  } catch (error) {
    return {
      sourceId: source.id,
      state: 'error',
      error: errorText(error),
    };
  }
}

async function readState(host: ExtensionHost, project: string, id: string, source: PageSource): Promise<PageSourceState> {
  if (source.type === 'table') {
    return readTableState(project, source);
  }
  const saved = await loadSaved(host, project, id, source.id, source.workflow);
  return {
    sourceId: source.id,
    state: activeSources.has(sourceKey(project, id, source.id)) ? 'running' : 'idle',
    ...(saved ? { data: saved.data, fetchedAt: saved.fetchedAt, filters: saved.filters } : {}),
  };
}

/** For `read_interfaces`: saved results and freshly read tables. Never starts a workflow and posts nothing. */
export async function readPageStates(this: ExtensionHost, project: string, interfaceId: string, page: InterfacePage): Promise<PageSourceState[]> {
  return Promise.all(page.sources.map(source => readState(this, project, interfaceId, source)));
}

async function readBlock(project: string, file: string): Promise<string> {
  if (!blockFileName.test(file)) {
    throw new Error('The file of a custom block must be a plain .html name.');
  }
  const target = join(project, '.unify', 'interfaces', file);
  const details = await lstat(target).catch(() => undefined);
  if (!details) {
    throw new Error(`There is no file called ${file} in .unify/interfaces.`);
  }
  if (!details.isFile()) {
    throw new Error(`${file} is not a plain file.`);
  }
  if (details.size > MAX_BLOCK_BYTES) {
    throw new Error(`${file} is larger than 512 KB.`);
  }
  return readFile(target, 'utf8');
}

/* ---------- Posting ---------- */

function publish(entry: OpenPage, state: PageSourceState): void {
  // Fields an update leaves out keep their value; progress, error and approval belong to one state only.
  const earlier = entry.states.get(state.sourceId);
  entry.states.set(state.sourceId, {
    ...state,
    data: state.data ?? earlier?.data,
    rows: state.rows ?? earlier?.rows,
    fetchedAt: state.fetchedAt ?? earlier?.fetchedAt,
    filters: state.filters ?? earlier?.filters,
  });
  entry.host.sidebar.postMessage({
    type: 'interfaceDataEvent',
    project: entry.project,
    interfaceId: entry.id,
    sources: [state],
  });
}

async function postBlock(entry: OpenPage, blockId: string, file: string): Promise<void> {
  const result = await readBlock(entry.project, file).then(
    html => ({ html }),
    (error: unknown) => ({ error: errorText(error) }),
  );
  if (!isWatched(entry)) {
    return;
  }
  entry.host.sidebar.postMessage({
    type: 'interfaceBlockEvent',
    project: entry.project,
    interfaceId: entry.id,
    blockId,
    ...result,
  });
}

/** Reads these sources and posts them together. A state published while reading is newer, so it wins. */
async function postStates(entry: OpenPage, sources: readonly PageSource[]): Promise<void> {
  const states = await Promise.all(sources.map(async source => {
    const before = entry.states.get(source.id);
    if (source.type === 'workflow' && before && before.state !== 'idle') {
      return before;
    }
    if (source.type === 'table') {
      entry.signatures.set(source.id, await tableSignature(entry.project, source));
    }
    const state = await readState(entry.host, entry.project, entry.id, source);
    const now = entry.states.get(source.id);
    if (now && now !== before) {
      return now;
    }
    entry.states.set(source.id, state);
    return state;
  }));
  if (!isWatched(entry)) {
    return;
  }
  entry.host.sidebar.postMessage({
    type: 'interfaceDataEvent',
    project: entry.project,
    interfaceId: entry.id,
    sources: states,
  });
}

/* ---------- Watching ---------- */

async function fileSignature(path: string): Promise<string> {
  const info = await stat(path);
  return `${path}:${info.mtimeMs}:${info.size}`;
}

async function tableSignature(project: string, source: TableSource): Promise<string> {
  try {
    return await fileSignature((await tableFile(project, source)).file);
  } catch (error) {
    return `error:${errorText(error)}`;
  }
}

async function blockSignature(project: string, file: string): Promise<string> {
  if (!blockFileName.test(file)) {
    return 'invalid';
  }
  return fileSignature(join(project, '.unify', 'interfaces', file)).catch(() => 'missing');
}

/** Notes the new signature and says whether it differs from the one before. */
function isChanged(entry: OpenPage, key: string, signature: string): boolean {
  if (entry.signatures.get(key) === signature) {
    return false;
  }
  entry.signatures.set(key, signature);
  return true;
}

async function scanPage(entry: OpenPage): Promise<void> {
  if (entry.scanning) {
    return;
  }
  entry.scanning = true;
  try {
    const { page } = entry;
    for (const source of page.sources) {
      if (source.type === 'table' && isChanged(entry, source.id, await tableSignature(entry.project, source))) {
        publish(entry, await readTableState(entry.project, source));
      }
    }
    for (const block of page.blocks) {
      if (block.type === 'custom' && isChanged(entry, `block:${block.id}`, await blockSignature(entry.project, block.file))) {
        await postBlock(entry, block.id, block.file);
      }
    }
  } finally {
    entry.scanning = false;
  }
}

function cancelPage(entry: OpenPage): void {
  for (const source of entry.page.sources) {
    cancelSource(sourceKey(entry.project, entry.id, source.id));
  }
}

/** The watched page, made when this is its first use, and marked as the one used last. */
function usePage(host: ExtensionHost, project: string, item: ProjectInterface & { page: InterfacePage }): OpenPage {
  const key = pageKey(project, item.interfaceId);
  const entry = openPages.get(key) ?? {
    host,
    project,
    id: item.interfaceId,
    page: item.page,
    states: new Map(),
    signatures: new Map(),
    scanning: false,
  };
  entry.page = item.page;
  openPages.delete(key);
  openPages.set(key, entry);
  for (const oldest of [...openPages.keys()].slice(0, -MAX_WATCHED)) {
    openPages.delete(oldest);
  }
  if (!poll) {
    poll = setInterval(() => openPages.forEach(page => void scanPage(page)), POLL_MS);
    poll.unref?.();
  }
  return entry;
}

function hasPage(item: ProjectInterface | undefined): item is ProjectInterface & { page: InterfacePage } {
  return item?.page !== undefined;
}

/** What decides a source's data. Labels, columns and timing can change without reading anything again. */
function dataKey(source: PageSource): string {
  return JSON.stringify(source.type === 'table' ? [source.file, source.path] : [source.workflow, source.inputs]);
}

function hasSameSource(page: InterfacePage, source: PageSource): boolean {
  return page.sources.some(other => other.id === source.id && dataKey(other) === dataKey(source));
}

/** Called after a definition file changed: watched pages pick up new and changed sources and custom blocks. */
export function interfacePagesChanged(this: ExtensionHost, project: string): void {
  const items = projectInterfaces(project, this);
  for (const [key, entry] of openPages) {
    if (entry.project !== project) {
      continue;
    }
    const item = items.find(candidate => candidate.interfaceId === entry.id);
    if (!item) {
      cancelPage(entry);
      openPages.delete(key);
      continue;
    }
    if (item.stale || !item.page) {
      // Broken for the moment, for example while it is being written: keep what is on screen.
      continue;
    }
    const before = entry.page;
    entry.page = item.page;
    for (const old of before.sources) {
      if (!hasSameSource(item.page, old)) {
        cancelSource(sourceKey(project, entry.id, old.id));
        entry.states.delete(old.id);
        entry.signatures.delete(old.id);
      }
    }
    const changed = item.page.sources.filter(source => !hasSameSource(before, source));
    if (changed.length) {
      void postStates(entry, changed);
    }
    for (const block of item.page.blocks) {
      if (block.type === 'custom' && !before.blocks.some(old => old.type === 'custom' && old.id === block.id && old.file === block.file)) {
        void postBlock(entry, block.id, block.file);
      }
    }
  }
}

/* ---------- Messages ---------- */

export async function handleInterfaceOpen(this: ExtensionHost, message: Message<'interfaceOpen'>): Promise<void> {
  const item = findPage(this, message.project, message.interfaceId);
  if (!hasPage(item)) {
    return;
  }
  const entry = usePage(this, message.project, item);
  await postStates(entry, item.page.sources);
  await Promise.all(item.page.blocks.map(async block => {
    if (block.type === 'custom') {
      entry.signatures.set(`block:${block.id}`, await blockSignature(entry.project, block.file));
      await postBlock(entry, block.id, block.file);
    }
  }));
}

export async function handleInterfaceRefresh(this: ExtensionHost, message: Message<'interfaceRefresh'>): Promise<void> {
  const item = findPage(this, message.project, message.interfaceId);
  if (!hasPage(item)) {
    return;
  }
  const entry = usePage(this, message.project, item);
  const values = filterValues(item.page.filters, message.filters);
  for (const source of item.page.sources) {
    if (message.sources && !message.sources.includes(source.id)) {
      continue;
    }
    if (source.type === 'table') {
      publish(entry, await readTableState(message.project, source));
      continue;
    }
    void runPageSource({
      host: this,
      project: message.project,
      interfaceId: item.interfaceId,
      page: item.page,
      source,
      filters: values,
      approve: message.approve,
      publish: state => publish(entry, state),
    });
  }
}

export function handleInterfaceCancel(this: ExtensionHost, message: Message<'interfaceCancel'>): void {
  const entry = openPages.get(pageKey(message.project, message.interfaceId));
  if (!entry?.page.sources.some(source => source.id === message.sourceId && source.type === 'workflow')) {
    return;
  }
  cancelSource(sourceKey(entry.project, entry.id, message.sourceId));
  // Also when nothing ran any more: the renderer may still show it as running.
  publish(entry, { sourceId: message.sourceId, state: 'idle' });
}

export async function handleInterfaceTableApply(this: ExtensionHost, message: Message<'interfaceTableApply'>): Promise<void> {
  const answer = (result: { applied: number; conflicts: Awaited<ReturnType<typeof applyTable>>['conflicts']; error?: string }) =>
    this.sidebar.postMessage({
      type: 'interfaceApplyResult',
      project: message.project,
      interfaceId: message.interfaceId,
      sourceId: message.sourceId,
      applied: result.applied,
      conflicts: result.conflicts,
      error: result.error,
    });
  const item = findPage(this, message.project, message.interfaceId);
  const source = item?.page?.sources.find((candidate): candidate is TableSource => candidate.id === message.sourceId && candidate.type === 'table');
  if (!hasPage(item) || !source) {
    answer({ applied: 0, conflicts: [], error: 'This table is no longer part of the page.' });
    return;
  }
  const entry = usePage(this, message.project, item);
  const result = await applyTable(message.project, source, message.edits);
  if (result.rows) {
    entry.signatures.set(source.id, await tableSignature(message.project, source));
    publish(entry, {
      sourceId: source.id,
      state: 'idle',
      rows: result.rows,
      fetchedAt: Date.now(),
    });
  }
  answer(result);
}

export function disposeInterfaceData(): void {
  if (poll) {
    clearInterval(poll);
    poll = undefined;
  }
  openPages.clear();
  disposeSourceRuns();
}
