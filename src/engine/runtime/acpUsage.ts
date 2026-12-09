/**
 * Token usage of ACP turns, which the ACP wire does not carry: the Unify agent runtime only reports context size
 * (`usage_update.used`) and Cursor reports nothing. Both are read from where the agents keep them instead:
 *
 *   Unify runtime  the session's event log (`<DSH_HOME>/sessions/<cwd>/<sessionId>/session.v4.jsonl[.zstd]`), whose
 *                  `assistant/message` events carry each model request's usage.
 *   Cursor         the dashboard's usage events (the same undocumented API as accounts/cursorUsage.ts), whose
 *                  `conversationId` is the ACP session id. Cursor lists them a few seconds after the request.
 *
 * Both give uncached input, cache reads, cache writes and output separately, like the Claude and Codex CLIs.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as zlib from 'node:zlib';
import { readCursorToken } from '../accounts/cursorUsage';
import { unifyHome } from '../unify/settings';
import type { TokenUsage, TurnUsage } from './oauthCli';

type Json = Record<string, unknown>;

const record = (value: unknown): Json | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined;
const tokens = (value: unknown): number => {
  const number = typeof value === 'string' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) && number > 0 ? number : 0;
};
const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

function emptyUsage(): TokenUsage {
  return {
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    cacheWrite5m: 0,
    output: 0,
  };
}

function addUsage(target: TokenUsage, raw: Json): void {
  target.input += tokens(raw.inputTokens);
  target.cacheRead += tokens(raw.cacheReadTokens ?? raw.cachedReadTokens);
  target.cacheWrite += tokens(raw.cacheWriteTokens ?? raw.cachedWriteTokens);
  target.output += tokens(raw.outputTokens);
}

const spent = (usage: TokenUsage): number => usage.input + usage.cacheRead + usage.cacheWrite + usage.output;

/** Unify runtime: model requests already counted, per session, so overlapping reads never count one twice. */
const countedSeqs = new Map<string, Set<number>>();
const logFiles = new Map<string, string>();

async function findSessionLog(sessionId: string): Promise<string | undefined> {
  const known = logFiles.get(sessionId);
  if (known) return known;
  const root = join(unifyHome(), 'agent-runtime', 'sessions');
  const folders = await readdir(root).catch(() => [] as string[]);
  for (const folder of folders) {
    for (const name of ['session.v4.jsonl.zstd', 'session.v4.jsonl']) {
      const file = join(root, folder, sessionId, name);
      if (await readFile(file).then(() => true, () => false)) {
        logFiles.set(sessionId, file);
        return file;
      }
    }
  }
  return undefined;
}

async function readSessionLog(file: string): Promise<string | undefined> {
  const bytes = await readFile(file).catch(() => undefined);
  if (!bytes) return undefined;
  if (!file.endsWith('.zstd')) return bytes.toString('utf8');
  const decompress = (zlib as unknown as { zstdDecompress?: typeof zlib.gunzip }).zstdDecompress;
  if (!decompress) return undefined;
  // A frame the runtime is still writing fails to decompress; the caller retries.
  return new Promise(resolve => decompress(bytes, (error, out) => resolve(error ? undefined : out.toString('utf8'))));
}

/**
 * Usage of the Unify-runtime requests in `sessionId` made at or after `since` (epoch ms) and not counted before.
 * Undefined when the session made none (or its log cannot be read).
 */
export async function unifyRuntimeTurnUsage(sessionId: string, since: number): Promise<TurnUsage | undefined> {
  // The runtime commits a request's event as the request ends, which can be just after the prompt resolves.
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await wait(500 * attempt);
    const file = await findSessionLog(sessionId);
    const text = file ? await readSessionLog(file) : undefined;
    if (!text) continue;
    const counted = countedSeqs.get(sessionId) ?? new Set<number>();
    countedSeqs.set(sessionId, counted);
    const total = emptyUsage();
    let context: number | undefined;
    for (const line of text.split('\n')) {
      if (!line.includes('"assistant/message"') || !line.includes('"usage"')) continue;
      let event: Json | undefined;
      try { event = record(JSON.parse(line)); } catch { continue; }
      const data = record(event?.data);
      const usage = record(data?.usage);
      const seq = event?.seq;
      if (event?.type !== 'assistant/message' || !usage || typeof seq !== 'number' || counted.has(seq)) continue;
      if (typeof event.time !== 'number' || event.time < since) continue;
      counted.add(seq);
      addUsage(total, usage);
      context = tokens(usage.inputTokens) + tokens(usage.cacheReadTokens) + tokens(usage.cacheWriteTokens);
    }
    if (spent(total) > 0) return { total, context };
  }
  return undefined;
}

/** Cursor: usage events already counted, and the earliest turn start per session (late events join a later turn). */
const countedCursorEvents = new Set<string>();
const cursorSessionStart = new Map<string, number>();
/** Cursor lists a request's event some seconds after it ends; these are the waits before each look. */
const CURSOR_POLLS_MS = [5_000, 15_000, 45_000];

async function cursorEvents(token: string, since: number): Promise<Json[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch('https://api2.cursor.sh/aiserver.v1.DashboardService/GetFilteredUsageEvents', {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', Accept: 'application/json' },
      body: JSON.stringify({ startDate: String(since - 60_000), endDate: String(Date.now() + 60_000), page: 1, pageSize: 100 }),
    });
    if (!response.ok) return [];
    const text = await response.text();
    if (text.length > 4 * 1024 * 1024) return [];
    const events = record(JSON.parse(text))?.usageEventsDisplay;
    return Array.isArray(events) ? events.map(record).filter((event): event is Json => !!event) : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Usage Cursor billed to `sessionId` that was not counted before, waiting for its events to be listed.
 * Undefined when Cursor lists none (signed out, offline, or the turn made no model request).
 */
export async function cursorTurnUsage(sessionId: string, since: number): Promise<TurnUsage | undefined> {
  const start = Math.min(since, cursorSessionStart.get(sessionId) ?? since);
  cursorSessionStart.set(sessionId, start);
  for (const delay of CURSOR_POLLS_MS) {
    await wait(delay);
    const token = await readCursorToken();
    if (!token) return undefined;
    const total = emptyUsage();
    for (const event of await cursorEvents(token, start)) {
      const id = event.usageEventId;
      const usage = record(event.tokenUsage);
      if (event.conversationId !== sessionId || typeof id !== 'string' || !usage || countedCursorEvents.has(id)) continue;
      if (tokens(event.timestamp) < start - 5_000) continue;
      countedCursorEvents.add(id);
      addUsage(total, usage);
    }
    // Cursor reports one event per billed request, not each request's prompt size, so the context is not known.
    if (spent(total) > 0) return { total, context: 0 };
  }
  return undefined;
}
