/**
 * Usage statistics for the Stats screen (screens/stats/adapter.ts), read from the per-turn token log the host
 * appends to (`logUsage` in host/prompt.ts: `<globalStorage>/usage-log.jsonl`, one JSON object per line).
 *
 *   usageStats   → usageStatsState   (or usageStatsError)
 *
 * The log only grows, so parsed lines are cached and later requests read just the bytes appended since.
 * Days and hours are the machine's local time, the same clock the user sees.
 */
import { promises as fsp } from 'node:fs';

export type UsageKind = 'main' | 'oneshot' | 'subagent' | 'keepalive' | 'explorer';

/** Token counts. `total` is input + cacheRead + cacheWrite + output. */
export interface UsageTokens {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  total: number;
}

export interface UsageStatsDay extends UsageTokens {
  /** Local date, `YYYY-MM-DD`. */
  date: string;
  /** Logged turns (one per agent turn, subagent session, one-shot or keep-alive). */
  turns: number;
  /** Total tokens per model name on this day. */
  byModel: Record<string, number>;
}

export interface UsageStatsModel extends UsageTokens {
  /** Model name as configured (`unify.models[].name`, or the subagent profile's model). */
  model: string;
  turns: number;
  /** Epoch milliseconds of the newest turn. */
  lastUsedAt: number;
}

export interface UsageStatsKind extends UsageTokens {
  kind: UsageKind;
  turns: number;
}

export interface UsageStats {
  /** Days that have at least one logged turn, oldest first. Days without usage are left out. */
  days: UsageStatsDay[];
  /** Every model, most total tokens first. */
  models: UsageStatsModel[];
  /** Turn kinds, most total tokens first. */
  kinds: UsageStatsKind[];
  /** Total tokens per local hour of day, index 0 = midnight. Always 24 entries. */
  hours: number[];
  /** All-time totals. */
  totals: UsageTokens & { turns: number; chats: number };
  /** Epoch milliseconds of the first and last logged turn; undefined when the log is empty. */
  firstAt?: number;
  lastAt?: number;
}

/** UI → engine */
export interface UsageStatsRequest {
  type: 'usageStats';
  requestId: string;
}

/** engine → UI */
export type UsageStatsReply =
  | ({ type: 'usageStatsState'; requestId?: string } & UsageStats)
  | { type: 'usageStatsError'; requestId?: string; message: string };

/** One chat's usage, for the chat summary panel (screens/chats/ChatSummary.tsx). */
export interface ChatUsage {
  chatId: string;
  /** Everything this chat spent: its own turns plus its subagents, explorers, one-shots and keep-alives. */
  totals: UsageTokens & { turns: number };
  /** Turn kinds, most total tokens first. */
  kinds: UsageStatsKind[];
  /** Models, most total tokens first. */
  models: UsageStatsModel[];
  /** Prompt size of the chat's latest main turn (what the model had in context); 0 before the first turn. */
  lastContext: number;
  /** Largest prompt size any main turn of this chat reached. */
  peakContext: number;
  /** Output tokens of the latest main turn. */
  lastOutput: number;
  firstAt?: number;
  lastAt?: number;
}

/** UI → engine */
export interface ChatUsageRequest {
  type: 'chatStats';
  requestId: string;
  chatId: string;
}

/** engine → UI */
export type ChatUsageReply =
  | ({ type: 'chatStatsState'; requestId?: string } & ChatUsage)
  | { type: 'chatStatsError'; requestId?: string; message: string };

interface LogLine {
  at: number;
  chatId: string;
  kind: UsageKind;
  model: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  /** Prompt size of that turn (0 when unknown); older lines without one use input + cacheRead + cacheWrite. */
  context: number;
}

interface LogCache {
  file: string;
  /** Bytes already parsed. A smaller file than this means it was replaced, so everything is read again. */
  offset: number;
  /** Bytes after the last newline, waiting for the rest of their line. */
  rest: string;
  lines: LogLine[];
}

let cache: LogCache | undefined;

const kinds: UsageKind[] = ['main', 'oneshot', 'subagent', 'keepalive', 'explorer'];

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function parseLine(text: string): LogLine | undefined {
  if (!text.trim()) return undefined;
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const at = Date.parse(String(raw.at));
    if (!Number.isFinite(at)) return undefined;
    const input = count(raw.input);
    const cacheRead = count(raw.cacheRead);
    const cacheWrite = count(raw.cacheWrite);
    return {
      at,
      chatId: typeof raw.chatId === 'string' ? raw.chatId : '',
      kind: kinds.includes(raw.kind as UsageKind) ? raw.kind as UsageKind : 'main',
      model: typeof raw.model === 'string' && raw.model ? raw.model : 'Unknown',
      input,
      cacheRead,
      cacheWrite,
      output: count(raw.output),
      // 0 means the agent does not report prompt size (Cursor); only lines that lack the field fall back to the sum.
      context: typeof raw.context === 'number' ? count(raw.context) : input + cacheRead + cacheWrite,
    };
  } catch {
    return undefined;
  }
}

/** Parsed log lines, reading only what was appended since the last call. A missing file is an empty log. */
async function readLog(file: string): Promise<LogLine[]> {
  if (!cache || cache.file !== file) cache = { file, offset: 0, rest: '', lines: [] };
  let size: number;
  try {
    size = (await fsp.stat(file)).size;
  } catch {
    cache = { file, offset: 0, rest: '', lines: [] };
    return [];
  }
  if (size < cache.offset) cache = { file, offset: 0, rest: '', lines: [] };
  if (size === cache.offset) return cache.lines;
  const handle = await fsp.open(file, 'r');
  try {
    const buffer = Buffer.alloc(size - cache.offset);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, cache.offset);
    const parts = (cache.rest + buffer.subarray(0, bytesRead).toString('utf8')).split('\n');
    cache.rest = parts.pop() ?? '';
    for (const part of parts) {
      const line = parseLine(part);
      if (line) cache.lines.push(line);
    }
    cache.offset += bytesRead;
  } finally {
    await handle.close();
  }
  return cache.lines;
}

function emptyTokens(): UsageTokens {
  return {
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    total: 0,
  };
}

function addTokens(target: UsageTokens, line: LogLine): void {
  target.input += line.input;
  target.cacheRead += line.cacheRead;
  target.cacheWrite += line.cacheWrite;
  target.output += line.output;
  target.total += line.input + line.cacheRead + line.cacheWrite + line.output;
}

function localDate(at: number): string {
  const date = new Date(at);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Aggregates log lines into the Stats screen's figures. Turns that used no tokens at all are skipped. */
export function aggregateUsage(lines: readonly LogLine[]): UsageStats {
  const days = new Map<string, UsageStatsDay>();
  const models = new Map<string, UsageStatsModel>();
  const kindTotals = new Map<UsageKind, UsageStatsKind>();
  const hours = new Array<number>(24).fill(0);
  const totals = { ...emptyTokens(), turns: 0, chats: 0 };
  const chats = new Set<string>();
  let firstAt: number | undefined;
  let lastAt: number | undefined;

  for (const line of lines) {
    const total = line.input + line.cacheRead + line.cacheWrite + line.output;
    if (total === 0) continue;
    const date = localDate(line.at);
    let day = days.get(date);
    if (!day) {
      day = { date, ...emptyTokens(), turns: 0, byModel: {} };
      days.set(date, day);
    }
    addTokens(day, line);
    day.turns += 1;
    day.byModel[line.model] = (day.byModel[line.model] ?? 0) + total;

    let model = models.get(line.model);
    if (!model) {
      model = { model: line.model, ...emptyTokens(), turns: 0, lastUsedAt: 0 };
      models.set(line.model, model);
    }
    addTokens(model, line);
    model.turns += 1;
    model.lastUsedAt = Math.max(model.lastUsedAt, line.at);

    let kind = kindTotals.get(line.kind);
    if (!kind) {
      kind = { kind: line.kind, ...emptyTokens(), turns: 0 };
      kindTotals.set(line.kind, kind);
    }
    addTokens(kind, line);
    kind.turns += 1;

    hours[new Date(line.at).getHours()] += total;
    addTokens(totals, line);
    totals.turns += 1;
    if (line.chatId) chats.add(line.chatId);
    firstAt = firstAt === undefined ? line.at : Math.min(firstAt, line.at);
    lastAt = lastAt === undefined ? line.at : Math.max(lastAt, line.at);
  }
  totals.chats = chats.size;

  return {
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
    models: [...models.values()].sort((a, b) => b.total - a.total),
    kinds: [...kindTotals.values()].sort((a, b) => b.total - a.total),
    hours,
    totals,
    firstAt,
    lastAt,
  };
}

/** Aggregates the log lines of one chat. Turns that used no tokens at all are skipped. */
export function aggregateChatUsage(lines: readonly LogLine[], chatId: string): ChatUsage {
  const own = lines.filter(line => line.chatId === chatId);
  const all = aggregateUsage(own);
  let lastContext = 0;
  let peakContext = 0;
  let lastOutput = 0;
  let lastMainAt = -Infinity;
  for (const line of own) {
    if (line.kind !== 'main' || line.input + line.cacheRead + line.cacheWrite + line.output === 0) continue;
    peakContext = Math.max(peakContext, line.context);
    if (line.at >= lastMainAt) {
      lastMainAt = line.at;
      lastContext = line.context;
      lastOutput = line.output;
    }
  }
  const { chats: _chats, ...totals } = all.totals;
  return {
    chatId,
    totals,
    kinds: all.kinds,
    models: all.models,
    lastContext,
    peakContext,
    lastOutput,
    firstAt: all.firstAt,
    lastAt: all.lastAt,
  };
}

/** Answers `chatStats` for one chat, from the same usage log as `usageStats`. */
export async function handleChatStatsRequest(file: string | undefined, chatId: string, send: (payload: unknown) => void): Promise<void> {
  if (!file) {
    send({ type: 'chatStatsError', message: 'Usage logging is not available in this host.' });
    return;
  }
  if (!chatId) {
    send({ type: 'chatStatsError', message: 'No chat was named.' });
    return;
  }
  try {
    send({ type: 'chatStatsState', ...aggregateChatUsage(await readLog(file), chatId) });
  } catch (error) {
    send({ type: 'chatStatsError', message: error instanceof Error ? error.message : String(error) });
  }
}

/** Answers `usageStats`. `file` is the usage log; without one the screen is told usage logging is unavailable. */
export async function handleUsageStatsRequest(file: string | undefined, send: (payload: unknown) => void): Promise<void> {
  if (!file) {
    send({ type: 'usageStatsError', message: 'Usage logging is not available in this host.' });
    return;
  }
  try {
    send({ type: 'usageStatsState', ...aggregateUsage(await readLog(file)) });
  } catch (error) {
    send({ type: 'usageStatsError', message: error instanceof Error ? error.message : String(error) });
  }
}
