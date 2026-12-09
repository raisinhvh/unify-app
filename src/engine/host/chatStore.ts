/**
 * Per-chat storage for timelines and transcripts. This module has no vscode import so tests can load it on its own.
 *
 * The engine runs on Electron's main thread, so saving must not cost O(history) while a reply streams. Each chat
 * file is a JSONL log of records:
 *   {"op":"init","subagents":{...}}        start of a full snapshot (written atomically on compaction)
 *   {"op":"add","item":...}                append an item
 *   {"op":"set","index":n,"item":...}      replace the item at an index
 *   {"op":"agent","id":"...","value":...}  replace one subagent (timelines only)
 *
 * The sidebar provider both replaces entries and mutates them in place (streamed text, settled tools). A save
 * therefore compares the older part of the list by object identity, re-serialises only the most recent
 * RECENT_WINDOW items (where in-place changes happen while a turn runs), and appends what changed. A save with
 * `full` (sent when a turn ends) rewrites the whole file, so any in-place change further back is never lost.
 * Legacy `<id>.<kind>.json` files still load; the next save converts them.
 */
import { appendFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SavedTimeline, TranscriptItem } from './types';

export type ChatFileKind = 'timeline' | 'transcript';

const ALL_KINDS: readonly ChatFileKind[] = ['timeline', 'transcript'];
const DEFAULT_DEBOUNCE_MS = 1500;
const READ_CONCURRENCY = 8;
/** Newest items re-serialised on every save; older ones are compared by identity only. */
const RECENT_WINDOW = 64;
/** A log is compacted once it holds this many records beyond twice its item count. */
const MIN_RECORDS_BEFORE_COMPACT = 128;

type Subagents = SavedTimeline['subagents'];

/** The live data the store writes from, read at flush time so a write always carries the latest state. */
export interface ChatStoreSource {
  timeline(id: string): SavedTimeline | undefined;
  transcript(id: string): TranscriptItem[] | undefined;
}

export interface MementoLike {
  get<T>(key: string, defaultValue?: T): T;
  update(key: string, value: unknown): PromiseLike<void> | Promise<void>;
}

export interface LegacyKeys {
  timelines: string;
  transcripts: string;
}

export interface LoadedChats {
  timelines: Record<string, SavedTimeline>;
  transcripts: Map<string, TranscriptItem[]>;
}

export interface ScheduleOptions {
  /** Rewrite the whole file on the next save, catching in-place changes older than the recent window. */
  full?: boolean;
}

/** A subagent as of the last save: its object (for identity), serialised form, and whether it was still running. */
interface SavedAgent {
  value: unknown;
  text: string;
  running: boolean;
}

/** What the last save wrote for one file, so the next save can write only the difference. */
interface Snapshot {
  /** The item objects as of the last save, for identity comparison. */
  items: unknown[];
  /** Serialised form of the items from `recentStart` on. */
  recent: string[];
  recentStart: number;
  /** Serialised form and object of each subagent as of the last save (timelines only). */
  agents: Map<string, SavedAgent>;
  /** Records in the file, to decide when to compact. */
  records: number;
}

interface LogRecord {
  op: string;
  index?: number;
  item?: unknown;
  id?: string;
  value?: unknown;
  subagents?: Subagents;
}

export class ChatStore {
  private readonly dirty = new Map<string, Set<ChatFileKind>>();
  /** Chats whose next save must rewrite the whole file. */
  private readonly fullRewrite = new Set<string>();
  /** Last write (or delete) per file; the next operation on the same file waits for it, so two never overlap. */
  private readonly chains = new Map<string, Promise<void>>();
  private readonly snapshots = new Map<string, Snapshot>();
  private timer?: NodeJS.Timeout;

  public constructor(
    public readonly folder: string,
    private readonly source: ChatStoreSource,
    private readonly debounceMs: number = DEFAULT_DEBOUNCE_MS,
  ) {}

  /** Reads every saved chat with a few reads in flight at once, so startup never blocks on a large archive. */
  public async loadAll(): Promise<LoadedChats> {
    const loaded: LoadedChats = { timelines: {}, transcripts: new Map() };
    let names: string[];
    try {
      names = await readdir(this.folder);
    } catch {
      return loaded;
    }
    const present = new Set(names);
    // When both exist, the JSONL file is newer: the legacy JSON is only removed after the JSONL write.
    const files = names
      .filter(name => !(name.endsWith('.json') && present.has(`${name}l`)))
      .map(parseFileName)
      .filter((file): file is ParsedName => file !== undefined);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < files.length) {
        const file = files[cursor++];
        try {
          const text = await readFile(join(this.folder, file.name), 'utf8');
          const value = file.jsonl ? decodeLog(text, file.kind) : JSON.parse(text) as unknown;
          if (file.kind === 'timeline') loaded.timelines[file.id] = value as SavedTimeline;
          else loaded.transcripts.set(file.id, value as TranscriptItem[]);
        } catch {
          // A damaged file loses only that one chat's history.
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, files.length) }, worker));
    return loaded;
  }

  /**
   * Moves the old single-key timelines and transcripts into per-chat files, then removes the keys. The files are
   * written before the keys are touched, so a crash in between loses nothing. Files that already exist win,
   * because they are newer than the keys.
   */
  public async migrateLegacy(memento: MementoLike, keys: LegacyKeys): Promise<void> {
    const timelines = memento.get<Record<string, SavedTimeline> | undefined>(keys.timelines, undefined);
    const transcripts = memento.get<Record<string, TranscriptItem[]> | undefined>(keys.transcripts, undefined);
    if (timelines === undefined && transcripts === undefined) return;
    await mkdir(this.folder, { recursive: true });
    for (const [id, value] of Object.entries(timelines ?? {})) await this.writeIfMissing(id, 'timeline', value);
    for (const [id, value] of Object.entries(transcripts ?? {})) await this.writeIfMissing(id, 'transcript', value);
    if (timelines !== undefined) await memento.update(keys.timelines, undefined);
    if (transcripts !== undefined) await memento.update(keys.transcripts, undefined);
  }

  /** Marks a chat's files as changed without scheduling a write. */
  public markDirty(id: string, kinds: readonly ChatFileKind[] = ALL_KINDS, options: ScheduleOptions = {}): void {
    const pending = this.dirty.get(id) ?? new Set<ChatFileKind>();
    for (const kind of kinds) pending.add(kind);
    this.dirty.set(id, pending);
    if (options.full) this.fullRewrite.add(id);
  }

  /** Marks a chat changed and writes it after the debounce window; streaming calls this constantly. */
  public schedule(id: string, kinds: readonly ChatFileKind[] = ALL_KINDS, options: ScheduleOptions = {}): void {
    this.markDirty(id, kinds, options);
    // A fixed window, not a sliding one, so a steady stream still saves every interval.
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.flushDirty().catch(() => undefined);
    }, this.debounceMs);
  }

  public hasDirty(): boolean {
    return this.dirty.size > 0;
  }

  /** Removes a chat's files, after any write to them that is still in flight. */
  public delete(id: string): Promise<void> {
    this.dirty.delete(id);
    this.fullRewrite.delete(id);
    return Promise.all(ALL_KINDS.map(kind => {
      const file = this.fileFor(id, kind);
      return this.enqueue(file, async () => {
        this.snapshots.delete(file);
        await Promise.all([file, this.legacyFileFor(id, kind)].map(path => unlink(path).catch(() => undefined)));
      });
    })).then(() => undefined);
  }

  /** Writes only the chats marked dirty, with the state they have right now. Resolves when those writes finish. */
  public flushDirty(): Promise<void> {
    const work = [...this.dirty];
    this.dirty.clear();
    const writes: Promise<void>[] = [];
    for (const [id, kinds] of work) {
      const full = this.fullRewrite.delete(id);
      for (const kind of kinds) {
        const file = this.fileFor(id, kind);
        if (kind === 'timeline') {
          const value = this.source.timeline(id);
          if (value === undefined) continue;
          writes.push(this.enqueue(file, () => this.save(file, value.timeline, value.subagents, full)));
        } else {
          const value = this.source.transcript(id);
          if (value === undefined) continue;
          writes.push(this.enqueue(file, () => this.save(file, value, undefined, full)));
        }
      }
    }
    return Promise.all(writes).then(() => undefined);
  }

  /** Cancels the debounce and waits until everything dirty is on disk. Used by dispose and shutdown. */
  public async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    await this.flushDirty();
    await Promise.all([...this.chains.values()]);
  }

  private fileFor(id: string, kind: ChatFileKind): string {
    return join(this.folder, `${encodeURIComponent(id)}.${kind}.jsonl`);
  }

  private legacyFileFor(id: string, kind: ChatFileKind): string {
    return join(this.folder, `${encodeURIComponent(id)}.${kind}.json`);
  }

  /** Appends the difference from the last save, or rewrites the file when there is no usable baseline. */
  private async save(file: string, items: readonly unknown[], subagents: Subagents | undefined, full: boolean): Promise<void> {
    const previous = this.snapshots.get(file);
    const diff = !full && previous && items.length >= previous.items.length
      ? diffAgainst(previous, items, subagents)
      : undefined;
    const compact = diff === undefined
      || previous!.records + diff.records.length > Math.max(MIN_RECORDS_BEFORE_COMPACT, items.length * 2);
    if (compact) {
      const snapshot = snapshotOf(items, subagents);
      const lines = [
        JSON.stringify({ op: 'init', subagents: subagents === undefined ? undefined : {} }),
        ...[...snapshot.agents].map(([id, agent]) => `{"op":"agent","id":${JSON.stringify(id)},"value":${agent.text}}`),
        ...items.map((item, index) => {
          const text = index >= snapshot.recentStart ? snapshot.recent[index - snapshot.recentStart] : JSON.stringify(item);
          return `{"op":"add","item":${text}}`;
        }),
      ];
      snapshot.records = lines.length;
      await this.writeAtomic(file, `${lines.join('\n')}\n`);
      this.snapshots.set(file, snapshot);
      // The legacy JSON copy is removed only once the JSONL file holds everything it did.
      await unlink(file.replace(/\.jsonl$/, '.json')).catch(() => undefined);
      return;
    }
    if (diff.records.length) await appendFile(file, `${diff.records.join('\n')}\n`, 'utf8');
    diff.snapshot.records = previous!.records + diff.records.length;
    this.snapshots.set(file, diff.snapshot);
  }

  private async writeIfMissing(id: string, kind: ChatFileKind, value: unknown): Promise<void> {
    if (await exists(this.fileFor(id, kind))) return;
    const file = this.legacyFileFor(id, kind);
    if (await exists(file)) return;
    await this.writeAtomic(file, JSON.stringify(value));
  }

  private async writeAtomic(file: string, text: string): Promise<void> {
    await mkdir(this.folder, { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, text, 'utf8');
    await rename(temporary, file);
  }

  private enqueue(file: string, operation: () => Promise<void>): Promise<void> {
    const previous = this.chains.get(file) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    const tracked = next.catch(() => undefined);
    this.chains.set(file, tracked);
    void tracked.then(() => {
      if (this.chains.get(file) === tracked) this.chains.delete(file);
    });
    return next;
  }
}

/** Serialises the recent window and every subagent, as the baseline after a full write. */
function snapshotOf(items: readonly unknown[], subagents: Subagents | undefined): Snapshot {
  const recentStart = Math.max(0, items.length - RECENT_WINDOW);
  const agents = new Map<string, SavedAgent>();
  for (const [id, value] of Object.entries(subagents ?? {})) agents.set(id, { value, text: JSON.stringify(value), running: isRunning(value) });
  return {
    items: items.slice(),
    recent: items.slice(recentStart).map(item => JSON.stringify(item)),
    recentStart,
    agents,
    records: 0,
  };
}

/**
 * The records that turn the last save into `items`. Older items are checked by identity (cheap); the recent window
 * and running subagents are re-serialised and compared as text. Returns undefined when a full rewrite is needed.
 */
function diffAgainst(
  previous: Snapshot,
  items: readonly unknown[],
  subagents: Subagents | undefined,
): { records: string[]; snapshot: Snapshot } | undefined {
  const records: string[] = [];
  const recentStart = Math.max(0, items.length - RECENT_WINDOW);
  const recent: string[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const isNew = index >= previous.items.length;
    if (index < recentStart) {
      // Items that just slid out of the window may have changed in place since the last save: compare their text.
      const wasRecent = !isNew && index >= previous.recentStart;
      if (wasRecent) {
        const text = JSON.stringify(item);
        if (text !== previous.recent[index - previous.recentStart]) records.push(`{"op":"set","index":${index},"item":${text}}`);
      } else if (isNew || item !== previous.items[index]) {
        records.push(`{"op":"set","index":${index},"item":${JSON.stringify(item)}}`);
      }
      continue;
    }
    const text = JSON.stringify(item);
    recent.push(text);
    if (isNew) {
      records.push(`{"op":"add","item":${text}}`);
      continue;
    }
    const before = index >= previous.recentStart ? previous.recent[index - previous.recentStart] : undefined;
    const unchanged = before !== undefined ? before === text : item === previous.items[index];
    if (!unchanged) records.push(`{"op":"set","index":${index},"item":${text}}`);
  }
  const agents = new Map<string, SavedAgent>();
  if (subagents !== undefined) {
    for (const id of previous.agents.keys()) if (!(id in subagents)) return undefined;
    for (const [id, value] of Object.entries(subagents)) {
      const before = previous.agents.get(id);
      const running = isRunning(value);
      // Finished subagents rarely change; the full rewrite at the end of a turn catches it when they do. One that was
      // running at the last save is re-serialised once more, since it usually finishes in place.
      const settled = before !== undefined && before.value === value && !running && !before.running;
      if (settled) {
        agents.set(id, before);
        continue;
      }
      const text = JSON.stringify(value);
      agents.set(id, { value, text, running });
      if (text !== before?.text) records.push(`{"op":"agent","id":${JSON.stringify(id)},"value":${text}}`);
    }
  }
  return { records, snapshot: { items: items.slice(), recent, recentStart, agents, records: 0 } };
}

function isRunning(agent: unknown): boolean {
  return typeof agent === 'object' && agent !== null && (agent as { state?: unknown }).state === 'running';
}

/** Replays a chat log. A torn final line (a crash mid-append) and anything after a damaged line are ignored. */
function decodeLog(text: string, kind: ChatFileKind): SavedTimeline | TranscriptItem[] {
  const items: unknown[] = [];
  let subagents: Record<string, unknown> = {};
  for (const line of text.split('\n')) {
    if (!line) continue;
    let record: LogRecord;
    try {
      record = JSON.parse(line) as LogRecord;
    } catch {
      break;
    }
    if (record.op === 'init') {
      items.length = 0;
      subagents = { ...record.subagents };
    } else if (record.op === 'add') {
      items.push(record.item);
    } else if (record.op === 'set' && typeof record.index === 'number' && record.index <= items.length) {
      items[record.index] = record.item;
    } else if (record.op === 'agent' && typeof record.id === 'string') {
      subagents[record.id] = record.value;
    }
  }
  if (kind === 'transcript') return items as TranscriptItem[];
  return { timeline: items as SavedTimeline['timeline'], subagents: subagents as Subagents };
}

interface ParsedName {
  name: string;
  id: string;
  kind: ChatFileKind;
  jsonl: boolean;
}

function parseFileName(name: string): ParsedName | undefined {
  for (const kind of ALL_KINDS) {
    for (const jsonl of [true, false]) {
      const suffix = `.${kind}.${jsonl ? 'jsonl' : 'json'}`;
      if (!name.endsWith(suffix)) continue;
      try {
        return { name, id: decodeURIComponent(name.slice(0, -suffix.length)), kind, jsonl };
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
