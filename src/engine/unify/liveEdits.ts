/**
 * Live edit preview (spec "Live edit preview in chat"): follows each edit tool call of one agent turn, from its first
 * streamed input to its result, and builds the diff its chat row shows.
 *
 * The files a call touches are read once, the first time the call names them, so the diff is always against the
 * file as it was before the edit landed. The last preview is kept, so the finished row still shows the change after
 * the file on disk has moved on.
 */
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import type { SidebarEditPreview } from '../sidebar/view';
import { buildEditPreview, editTargets, isEditTool } from '../runtime/editPreview';

/** Larger files are not read; their preview has changes but no file context. */
const MAX_FILE_BYTES = 2_000_000;

/** Fewest milliseconds between two rebuilds of one streaming call's preview. */
const MIN_REBUILD_MS = 150;
/** A rebuild that took X ms keeps the next one at least X times this away, so huge files cannot peg the thread. */
const REBUILD_COST_FACTOR = 5;

interface TrackedCall {
  name: string;
  files: Record<string, string | undefined>;
  preview?: SidebarEditPreview;
  /** The newest input seen, so a skipped rebuild can still be made exact later. */
  latestInput?: Record<string, unknown>;
  /** The input the cached preview was built from. */
  builtInput?: Record<string, unknown>;
  /** Earliest time a streaming update may rebuild again. */
  nextRebuildAt: number;
}

export class LiveEdits {
  private readonly calls = new Map<string, TrackedCall>();

  constructor(private readonly cwd: string) {}

  /** Whether a tool name is one this tracker previews. */
  static handles(name: string): boolean {
    return isEditTool(name);
  }

  /**
   * ACP runtimes title a call for people ("Edit src/a.ts", "Writing file") and give its kind separately.
   * Returns the edit tool name to preview the call as, or undefined when it is not an edit.
   */
  static acpToolName(title: string, rawKind: string, input: Record<string, unknown>): string | undefined {
    const first = title.trim().split(/\s+/)[0] || '';
    if (isEditTool(first)) {
      return first;
    }
    if (rawKind.toLowerCase() !== 'edit' && !/edit|write|patch/i.test(title)) {
      return undefined;
    }
    // DSH's str_replace_editor is one tool with commands; only these change the file (`view` does not).
    if (typeof input.command === 'string' && /str_?replace_?editor/i.test(first)) {
      return ({ str_replace: 'Edit', create: 'Write', insert: 'insert' } as Record<string, string>)[input.command];
    }
    if (Array.isArray(input.edits)) {
      return 'MultiEdit';
    }
    if ('old_string' in input || 'old_str' in input) {
      return 'Edit';
    }
    if ('replacement' in input && 'startLine' in input) {
      return 'edit_range';
    }
    if ('content' in input) {
      return 'Write';
    }
    if ('patch' in input || typeof input.input === 'string') {
      return 'apply_patch';
    }
    return undefined;
  }

  /**
   * The preview for a call's input so far (`streaming`) or complete. Undefined until the input names a file.
   * Streaming updates rebuild at most every ~150 ms (more when a build is slow) and return the cached preview in between.
   */
  update(id: string, name: string, input: Record<string, unknown>, streaming: boolean): SidebarEditPreview | undefined {
    const call = this.calls.get(id) ?? { name, files: {}, nextRebuildAt: 0 };
    this.calls.set(id, call);
    call.name = name;
    call.latestInput = input;
    if (streaming && call.preview && Date.now() < call.nextRebuildAt) {
      return call.preview;
    }
    this.rebuild(call, streaming);
    return call.preview;
  }

  /** Tracks a call and reads the files its whole input names, without building a preview (for replayed input). */
  prime(id: string, name: string, input: Record<string, unknown>): void {
    const call = this.calls.get(id) ?? { name, files: {}, nextRebuildAt: 0 };
    this.calls.set(id, call);
    call.name = name;
    for (const target of editTargets(name, input)) {
      if (!(target in call.files)) {
        call.files[target] = this.readBefore(target);
      }
    }
  }

  private rebuild(call: TrackedCall, streaming: boolean): void {
    const input = call.latestInput ?? {};
    call.builtInput = input;
    for (const target of editTargets(call.name, input)) {
      if (!(target in call.files)) {
        call.files[target] = this.readBefore(target);
      }
    }
    const startedAt = Date.now();
    const preview = buildEditPreview({ name: call.name, input, streaming, files: call.files, displayPath: raw => this.displayPath(raw) });
    if (preview) {
      call.preview = preview;
    }
    const cost = Date.now() - startedAt;
    call.nextRebuildAt = Date.now() + Math.max(MIN_REBUILD_MS, cost * REBUILD_COST_FACTOR);
  }

  /** The workspace-relative, forward-slash paths a tracked call names. Paths outside the workspace are left out. */
  targets(id: string): string[] {
    const call = this.calls.get(id);
    if (!call) return [];
    return Object.keys(call.files)
      .map(raw => relative(this.cwd, this.absolutePath(raw)))
      .filter(rel => rel && !rel.startsWith('..') && !isAbsolute(rel))
      .map(rel => rel.replace(/\\/g, '/'));
  }

  /** The last preview of a call, marked finished (and failed when `error` is set). Forgets the call. */
  finish(id: string, error?: string): SidebarEditPreview | undefined {
    const call = this.calls.get(id);
    this.calls.delete(id);
    if (!call) {
      return undefined;
    }
    // A throttled streaming update may have skipped the newest input; the finished row must be exact.
    if (call.latestInput && call.latestInput !== call.builtInput) {
      this.rebuild(call, false);
    }
    if (!call.preview) {
      return undefined;
    }
    return { ...call.preview, streaming: false, ...(error ? { error } : {}) };
  }

  /** The last preview of a call without finishing it. */
  current(id: string): SidebarEditPreview | undefined {
    return this.calls.get(id)?.preview;
  }

  clear(): void {
    this.calls.clear();
  }

  private absolutePath(raw: string): string {
    return isAbsolute(raw) ? raw : resolve(this.cwd, raw);
  }

  private displayPath(raw: string): string {
    const absolute = this.absolutePath(raw);
    const inside = relative(this.cwd, absolute);
    return (inside && !inside.startsWith('..') && !isAbsolute(inside) ? inside : absolute).replace(/\\/g, '/');
  }

  private readBefore(raw: string): string | undefined {
    try {
      const path = this.absolutePath(raw);
      if (statSync(path).size > MAX_FILE_BYTES) {
        return undefined;
      }
      return readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
  }
}
