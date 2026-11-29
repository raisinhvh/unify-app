/**
 * Per-chat storage for timelines and transcripts. The workspaceState file used to hold every chat's timeline in one
 * key, so each save rewrote megabytes on the main thread. Now each chat has its own small files, and only the chats
 * that changed are written, asynchronously. This module has no vscode import so tests can load it on its own.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SavedTimeline, TranscriptItem } from './types';

export type ChatFileKind = 'timeline' | 'transcript';

const ALL_KINDS: readonly ChatFileKind[] = ['timeline', 'transcript'];
const DEFAULT_DEBOUNCE_MS = 1500;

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

export class ChatStore {
  private readonly dirty = new Map<string, Set<ChatFileKind>>();
  /** Last write (or delete) per file; the next operation on the same file waits for it, so two never overlap. */
  private readonly chains = new Map<string, Promise<void>>();
  private timer?: NodeJS.Timeout;

  public constructor(
    public readonly folder: string,
    private readonly source: ChatStoreSource,
    private readonly debounceMs: number = DEFAULT_DEBOUNCE_MS,
  ) {}

  /** Reads every saved chat. Synchronous: it only runs once, at startup. */
  public loadAll(): LoadedChats {
    const loaded: LoadedChats = { timelines: {}, transcripts: new Map() };
    let names: string[] = [];
    try { names = readdirSync(this.folder); } catch { return loaded; }
    for (const name of names) {
      const parsed = parseFileName(name);
      if (!parsed) continue;
      try {
        const value = JSON.parse(readFileSync(join(this.folder, name), 'utf8')) as unknown;
        if (parsed.kind === 'timeline') loaded.timelines[parsed.id] = value as SavedTimeline;
        else loaded.transcripts.set(parsed.id, value as TranscriptItem[]);
      } catch {
        // A damaged file loses only that one chat's history.
      }
    }
    return loaded;
  }

  /**
   * Moves the old single-key timelines and transcripts into per-chat files, then removes the keys. The files are
   * written synchronously before the keys are touched, so a crash in between loses nothing. Files that already
   * exist win, because they are newer than the keys.
   */
  public async migrateLegacy(memento: MementoLike, keys: LegacyKeys): Promise<void> {
    const timelines = memento.get<Record<string, SavedTimeline> | undefined>(keys.timelines, undefined);
    const transcripts = memento.get<Record<string, TranscriptItem[]> | undefined>(keys.transcripts, undefined);
    if (timelines === undefined && transcripts === undefined) return;
    mkdirSync(this.folder, { recursive: true });
    for (const [id, value] of Object.entries(timelines ?? {})) this.writeIfMissing(id, 'timeline', value);
    for (const [id, value] of Object.entries(transcripts ?? {})) this.writeIfMissing(id, 'transcript', value);
    if (timelines !== undefined) await memento.update(keys.timelines, undefined);
    if (transcripts !== undefined) await memento.update(keys.transcripts, undefined);
  }

  /** Marks a chat's files as changed without scheduling a write. */
  public markDirty(id: string, kinds: readonly ChatFileKind[] = ALL_KINDS): void {
    const pending = this.dirty.get(id) ?? new Set<ChatFileKind>();
    for (const kind of kinds) pending.add(kind);
    this.dirty.set(id, pending);
  }

  /** Marks a chat changed and writes it after the debounce window; streaming calls this constantly. */
  public schedule(id: string, kinds: readonly ChatFileKind[] = ALL_KINDS): void {
    this.markDirty(id, kinds);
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
    return Promise.all(ALL_KINDS.map(kind => {
      const file = this.fileFor(id, kind);
      return this.enqueue(file, () => unlink(file).catch(() => undefined));
    })).then(() => undefined);
  }

  /** Writes only the chats marked dirty, with the state they have right now. Resolves when those writes finish. */
  public flushDirty(): Promise<void> {
    const work = [...this.dirty];
    this.dirty.clear();
    const writes: Promise<void>[] = [];
    for (const [id, kinds] of work) {
      for (const kind of kinds) {
        const value = kind === 'timeline' ? this.source.timeline(id) : this.source.transcript(id);
        if (value === undefined) continue;
        const file = this.fileFor(id, kind);
        const text = JSON.stringify(value);
        writes.push(this.enqueue(file, () => this.writeAtomic(file, text)));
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
    return join(this.folder, `${encodeURIComponent(id)}.${kind}.json`);
  }

  private writeIfMissing(id: string, kind: ChatFileKind, value: unknown): void {
    const file = this.fileFor(id, kind);
    if (existsSync(file)) return;
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(value), 'utf8');
    renameSync(temporary, file);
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

function parseFileName(name: string): { id: string; kind: ChatFileKind } | undefined {
  for (const kind of ALL_KINDS) {
    const suffix = `.${kind}.json`;
    if (!name.endsWith(suffix)) continue;
    try {
      return { id: decodeURIComponent(name.slice(0, -suffix.length)), kind };
    } catch {
      return undefined;
    }
  }
  return undefined;
}
