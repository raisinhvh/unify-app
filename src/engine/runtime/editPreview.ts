import type { SidebarEditPreview, SidebarEditLine } from '../sidebar/view';

function linesOf(text: string): string[] {
  if (!text) return [];
  const lines = text.split('\n').map(line => line.replace(/\r$/, ''));
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

interface SplitCache {
  raw: string;
  lines: string[];
  joined: string;
}

let lastSplit: SplitCache | undefined;

/** Split of the file an edit starts from; the same file is split once across a streamed call's many rebuilds. */
function cachedSplit(raw: string): SplitCache {
  if (lastSplit && lastSplit.raw === raw) return lastSplit;
  const lines = linesOf(raw);
  lastSplit = { raw, lines, joined: lines.join('\n') };
  return lastSplit;
}

function nameOf(name: string): string {
  return name.replace(/^mcp__.+?__/i, '').toLowerCase().replace(/[_-]/g, '');
}

/** Recover the usable object members from a streamed JSON prefix. */
export function parsePartialJson(text: string): Record<string, unknown> | undefined {
  try {
    const complete = JSON.parse(text);
    return complete && typeof complete === 'object' && !Array.isArray(complete) ? complete : undefined;
  } catch { /* A prefix can be repaired below. */ }
  if (!text.trimStart().startsWith('{')) return undefined;
  let source = text;
  for (let attempt = 0; attempt < text.length + 2; attempt++) {
    const stack: string[] = [];
    let quoted = false;
    let escape = false;
    let stringStart = -1;
    for (let index = 0; index < source.length; index++) {
      const char = source[index];
      if (quoted) {
        if (escape) escape = false;
        else if (char === '\\') escape = true;
        else if (char === '"') quoted = false;
      } else if (char === '"') {
        quoted = true;
        stringStart = index;
      } else if (char === '{' || char === '[') stack.push(char);
      else if (char === '}' || char === ']') stack.pop();
    }
    if (quoted) {
      const tail = source.slice(stringStart + 1);
      const unicode = tail.match(/\\u[0-9a-fA-F]{0,3}$/);
      if (unicode) source = source.slice(0, -unicode[0].length);
      else if (escape) source = source.slice(0, -1);
      source += '"';
    }
    const repaired = source + stack.reverse().map(char => char === '{' ? '}' : ']').join('');
    try {
      const result = JSON.parse(repaired);
      return result && typeof result === 'object' && !Array.isArray(result) ? result : undefined;
    } catch { /* Remove the last incomplete member or token and retry. */ }
    const end = source.trimEnd();
    if (end.length <= 1) break;
    if (quoted) source = source.slice(0, stringStart);
    else source = end.slice(0, -1);
  }
  return undefined;
}

/** Recognize edit tools regardless of MCP namespace and separator spelling. */
export function isEditTool(name: string): boolean {
  return new Set(['edit', 'multiedit', 'write', 'strreplace', 'strreplacebasededittool', 'writefile', 'editfile', 'editrange', 'applypatch', 'notebookedit']).has(nameOf(name));
}

function patchText(input: Record<string, unknown>): string {
  for (const value of [input.patch, input.input, input.command]) {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
      const found = value.slice(1).find(part => typeof part === 'string' && part.includes('*** '));
      if (typeof found === 'string') return found;
    }
  }
  return '';
}

/** List raw file targets, preserving patch order and excluding duplicates. */
export function editTargets(name: string, input: Record<string, unknown>): string[] {
  if (nameOf(name) === 'applypatch') {
    return [...new Set([...patchText(input).matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)\r?$/gm)].map(match => match[1]))];
  }
  const path = input.file_path ?? input.path ?? input.notebook_path;
  return typeof path === 'string' && path ? [path] : [];
}

function lineDiff(before: string[], after: string[]): SidebarEditLine[] {
  // Only the changed middle is diffed: an edit to a large file keeps its numbering and stays cheap at stream rate.
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix
    && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) {
    suffix++;
  }
  const oldMiddle = before.slice(prefix, before.length - suffix);
  const newMiddle = after.slice(prefix, after.length - suffix);
  const result: SidebarEditLine[] = [];
  // Only the 3 lines next to the change matter as context; contextHunks trims the rest.
  for (let index = Math.max(0, prefix - 3); index < prefix; index++) {
    result.push({ kind: 'context', text: before[index], oldLine: index + 1, newLine: index + 1 });
  }
  result.push(...middleDiff(oldMiddle, newMiddle, prefix));
  for (let offset = 0; offset < Math.min(3, suffix); offset++) {
    const oldIndex = before.length - suffix + offset;
    const newIndex = after.length - suffix + offset;
    result.push({ kind: 'context', text: before[oldIndex], oldLine: oldIndex + 1, newLine: newIndex + 1 });
  }
  return result;
}

/** Total inner-loop steps one preview may spend on diffing before the rest falls back to delete + add. */
const DIFF_WORK_BUDGET = 3_000_000;
/** Largest edit distance one unanchored stretch is searched for. */
const MAX_STRETCH_DISTANCE = 400;
/** Deepest anchor recursion before a stretch is searched directly. */
const MAX_ANCHOR_DEPTH = 40;

interface DiffContext {
  before: string[];
  after: string[];
  beforeIds: Int32Array;
  afterIds: Int32Array;
  offset: number;
  result: SidebarEditLine[];
  work: { left: number };
  beforeCount: Int32Array;
  afterCount: Int32Array;
  afterPosition: Int32Array;
}

function emitContext(context: DiffContext, oldIndex: number, newIndex: number): void {
  context.result.push({
    kind: 'context', text: context.before[oldIndex],
    oldLine: context.offset + oldIndex + 1, newLine: context.offset + newIndex + 1,
  });
}

function emitRemoved(context: DiffContext, from: number, to: number): void {
  for (let index = from; index < to; index++) {
    context.result.push({ kind: 'removed', text: context.before[index], oldLine: context.offset + index + 1 });
  }
}

function emitAdded(context: DiffContext, from: number, to: number): void {
  for (let index = from; index < to; index++) {
    context.result.push({ kind: 'added', text: context.after[index], newLine: context.offset + index + 1 });
  }
}

/** Line diff of the changed middle; `offset` lines precede it in both versions. Cost is bounded by DIFF_WORK_BUDGET. */
function middleDiff(before: string[], after: string[], offset: number): SidebarEditLine[] {
  const ids = new Map<string, number>();
  const intern = (line: string): number => {
    let id = ids.get(line);
    if (id === undefined) {
      id = ids.size;
      ids.set(line, id);
    }
    return id;
  };
  const beforeIds = Int32Array.from(before, intern);
  const afterIds = Int32Array.from(after, intern);
  const context: DiffContext = {
    before, after, beforeIds, afterIds, offset, result: [], work: { left: DIFF_WORK_BUDGET },
    beforeCount: new Int32Array(ids.size),
    afterCount: new Int32Array(ids.size),
    afterPosition: new Int32Array(ids.size),
  };
  diffRange(context, 0, before.length, 0, after.length, 0);
  return context.result;
}

/** Diff before[a0,a1) against after[b0,b1): trim the shared ends, then anchor or search the rest. */
function diffRange(context: DiffContext, a0: number, a1: number, b0: number, b1: number, depth: number): void {
  const { beforeIds, afterIds } = context;
  while (a0 < a1 && b0 < b1 && beforeIds[a0] === afterIds[b0]) {
    emitContext(context, a0++, b0++);
  }
  let tailA = a1;
  let tailB = b1;
  while (a0 < tailA && b0 < tailB && beforeIds[tailA - 1] === afterIds[tailB - 1]) {
    tailA--;
    tailB--;
  }
  diffCore(context, a0, tailA, b0, tailB, depth);
  for (let index = 0; index < a1 - tailA; index++) {
    emitContext(context, tailA + index, tailB + index);
  }
}

function diffCore(context: DiffContext, a0: number, a1: number, b0: number, b1: number, depth: number): void {
  if (a0 === a1) {
    emitAdded(context, b0, b1);
    return;
  }
  if (b0 === b1) {
    emitRemoved(context, a0, a1);
    return;
  }
  const anchors = depth < MAX_ANCHOR_DEPTH ? uniqueAnchors(context, a0, a1, b0, b1) : [];
  if (anchors.length) {
    let oldCursor = a0;
    let newCursor = b0;
    for (const [oldIndex, newIndex] of anchors) {
      diffRange(context, oldCursor, oldIndex, newCursor, newIndex, depth + 1);
      emitContext(context, oldIndex, newIndex);
      oldCursor = oldIndex + 1;
      newCursor = newIndex + 1;
    }
    diffRange(context, oldCursor, a1, newCursor, b1, depth + 1);
    return;
  }
  const searched = boundedMyers(context, a0, a1, b0, b1);
  if (searched) {
    for (const line of searched) context.result.push(line);
    return;
  }
  emitRemoved(context, a0, a1);
  emitAdded(context, b0, b1);
}

/** Lines occurring exactly once on each side, in the longest run that keeps both orders. */
function uniqueAnchors(context: DiffContext, a0: number, a1: number, b0: number, b1: number): Array<[number, number]> {
  const { beforeIds, afterIds, beforeCount, afterCount, afterPosition } = context;
  for (let index = a0; index < a1; index++) beforeCount[beforeIds[index]]++;
  for (let index = b0; index < b1; index++) {
    afterCount[afterIds[index]]++;
    afterPosition[afterIds[index]] = index;
  }
  const pairs: Array<[number, number]> = [];
  for (let index = a0; index < a1; index++) {
    const id = beforeIds[index];
    if (beforeCount[id] === 1 && afterCount[id] === 1) pairs.push([index, afterPosition[id]]);
  }
  for (let index = a0; index < a1; index++) beforeCount[beforeIds[index]] = 0;
  for (let index = b0; index < b1; index++) afterCount[afterIds[index]] = 0;
  context.work.left -= (a1 - a0) + (b1 - b0);
  if (pairs.length < 2) return pairs;
  // Patience longest increasing subsequence over the new-side positions.
  const tails: number[] = [];
  const previous = new Int32Array(pairs.length).fill(-1);
  for (let pair = 0; pair < pairs.length; pair++) {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[tails[middle]][1] < pairs[pair][1]) low = middle + 1;
      else high = middle;
    }
    if (low > 0) previous[pair] = tails[low - 1];
    tails[low] = pair;
  }
  const chain: Array<[number, number]> = [];
  for (let pair = tails[tails.length - 1]; pair >= 0; pair = previous[pair]) chain.push(pairs[pair]);
  return chain.reverse();
}

/** Myers diff of one stretch; undefined when it needs more than the distance or work allowed. */
function boundedMyers(context: DiffContext, a0: number, a1: number, b0: number, b1: number): SidebarEditLine[] | undefined {
  const { beforeIds, afterIds, work } = context;
  const n = a1 - a0;
  const m = b1 - b0;
  const max = Math.min(n + m, MAX_STRETCH_DISTANCE);
  const base = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(base - d - 1, base + d + 2));
    work.left -= d + 1;
    if (work.left < 0) return undefined;
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[base + k - 1] < v[base + k + 1]) ? v[base + k + 1] : v[base + k - 1] + 1;
      let y = x - k;
      const startX = x;
      while (x < n && y < m && beforeIds[a0 + x] === afterIds[b0 + y]) {
        x++;
        y++;
      }
      work.left -= x - startX;
      v[base + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return undefined;
  const reversed: SidebarEditLine[] = [];
  const lineAt = (kind: 'context' | 'removed' | 'added', x: number, y: number): SidebarEditLine => {
    if (kind === 'context') {
      return { kind, text: context.before[a0 + x], oldLine: context.offset + a0 + x + 1, newLine: context.offset + b0 + y + 1 };
    }
    if (kind === 'removed') return { kind, text: context.before[a0 + x], oldLine: context.offset + a0 + x + 1 };
    return { kind, text: context.after[b0 + y], newLine: context.offset + b0 + y + 1 };
  };
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const snapshot = trace[d];
    const at = (k: number): number => snapshot[k + d + 1];
    const k = x - y;
    const insertion = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const previousX = at(insertion ? k + 1 : k - 1);
    const editX = insertion ? previousX : previousX + 1;
    const editY = editX - k;
    while (x > editX && y > editY) {
      x--;
      y--;
      reversed.push(lineAt('context', x, y));
    }
    if (insertion) {
      y--;
      reversed.push(lineAt('added', x, y));
    } else {
      x--;
      reversed.push(lineAt('removed', x, y));
    }
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    reversed.push(lineAt('context', x, y));
  }
  return reversed.reverse();
}

function contextHunks(diff: SidebarEditLine[]): SidebarEditLine[] {
  const keep = new Set<number>();
  for (let index = 0; index < diff.length; index++) {
    if (diff[index].kind === 'context') continue;
    for (let nearby = Math.max(0, index - 3); nearby <= Math.min(diff.length - 1, index + 3); nearby++) keep.add(nearby);
  }
  return diff.filter((_, index) => keep.has(index));
}

function text(input: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) if (typeof input[key] === 'string') return input[key] as string;
  return undefined;
}

function patchLines(patch: string, files: Record<string, string | undefined>): SidebarEditLine[] {
  const result: SidebarEditLine[] = [];
  let path = '';
  let old = 1;
  let next = 1;
  let inside = false;
  for (const line of linesOf(patch)) {
    const header = line.match(/^\*\*\* (Update|Add|Delete) File: (.+)$/);
    if (header) {
      path = header[2];
      old = 1;
      next = 1;
      inside = header[1] !== 'Update';
      continue;
    }
    if (line.startsWith('@@')) {
      inside = true;
      // A unified diff hunk ("@@ -12,3 +12,4 @@") gives exact line numbers; an apply_patch hunk gives an anchor line.
      const numbered = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (numbered) {
        old = Math.max(1, Number(numbered[1]));
        next = Math.max(1, Number(numbered[2]));
        continue;
      }
      const anchor = line.slice(2).replace(/^\s+|\s+$/g, '');
      const source = linesOf(files[path] ?? '');
      const found = anchor ? source.indexOf(anchor, old - 1) : -1;
      if (found >= 0) old = found + 1;
      next = old;
      continue;
    }
    if (!inside || !path || line.startsWith('***')) continue;
    if (line.startsWith(' ')) result.push({ kind: 'context', text: line.slice(1), oldLine: old++, newLine: next++ });
    else if (line.startsWith('-')) result.push({ kind: 'removed', text: line.slice(1), oldLine: old++ });
    else if (line.startsWith('+')) result.push({ kind: 'added', text: line.slice(1), newLine: next++ });
  }
  return result;
}

/** Build a numbered, context-limited preview without reading the filesystem. */
export function buildEditPreview(options: {
  name: string;
  input: Record<string, unknown>;
  streaming: boolean;
  files: Record<string, string | undefined>;
  displayPath: (raw: string) => string;
}): SidebarEditPreview | undefined {
  const { name, input, streaming, files, displayPath } = options;
  const targets = editTargets(name, input);
  if (!targets.length) return undefined;
  const tool = nameOf(name);
  const split = cachedSplit(files[targets[0]] ?? '');
  const original = split.lines;
  let diff: SidebarEditLine[] = [];
  if (tool === 'applypatch') diff = patchLines(patchText(input), files);
  else if (tool === 'notebookedit') diff = [];
  // `file_text` is str_replace_editor's `create` content.
  else if (tool === 'write' || tool === 'writefile') diff = contextHunks(lineDiff(original, linesOf(text(input, 'content', 'file_text') ?? '')));
  else if (tool === 'editrange') {
    const start = Math.max(1, Number(input.startLine) || 1);
    const end = Math.max(start - 1, Number(input.endLine) || start);
    const updated = [...original.slice(0, start - 1), ...linesOf(text(input, 'replacement') ?? ''), ...original.slice(end)];
    diff = contextHunks(lineDiff(original, updated));
  } else if (tool === 'insert') {
    // str_replace_editor `insert`: new_str goes after line insert_line (0 puts it first).
    const after = Math.min(original.length, Math.max(0, Number(input.insert_line) || 0));
    const updated = [...original.slice(0, after), ...linesOf(text(input, 'new_str', 'new_string') ?? ''), ...original.slice(after)];
    diff = contextHunks(lineDiff(original, updated));
  } else {
    const edits = tool === 'multiedit' && Array.isArray(input.edits) ? input.edits : [input];
    let current = original.join('\n');
    for (const edit of edits) {
      if (!edit || typeof edit !== 'object') continue;
      const fields = edit as Record<string, unknown>;
      const oldText = text(fields, 'old_string', 'old_str');
      if (!oldText) continue;
      const replacement = text(fields, 'new_string', 'new_str') ?? '';
      // An old_string the file doesn't contain will fail the edit; it must not read as replacing the whole file.
      const position = current.indexOf(oldText);
      if (position < 0) continue;
      current = fields.replace_all === true
        ? current.split(oldText).join(replacement)
        : current.slice(0, position) + replacement + current.slice(position + oldText.length);
    }
    diff = contextHunks(lineDiff(original, linesOf(current)));
  }
  const additions = diff.filter(line => line.kind === 'added').length;
  const deletions = diff.filter(line => line.kind === 'removed').length;
  return {
    path: displayPath(targets[0]), files: Math.max(1, targets.length),
    lines: diff.slice(0, 400), additions, deletions, streaming,
    ...(diff.length > 400 ? { truncated: true } : {}),
  };
}

/** Extract a short human-readable error from a tool result. */
export function errorText(content: unknown): string | undefined {
  const value = typeof content === 'string' ? content : Array.isArray(content)
    ? content.find(item => item && item.type === 'text' && typeof item.text === 'string')?.text : undefined;
  return typeof value === 'string' ? value.replace(/<\/?tool_use_error>/g, '').trim().slice(0, 300) || undefined : undefined;
}
