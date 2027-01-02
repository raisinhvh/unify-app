import { codexHeaders, freshCodexTokens } from '../accounts/codexAuth';
import type { CodexTokens } from '../accounts/codexAuth';
import type { DelegateToolInfo } from '../delegate/host';
import type { CodexAuth } from './imageGen';
import { SEND_MEDIA } from './media';

type Json = Record<string, unknown>;

export const GENERATE_SOUND = 'generate_sound';
export const LIST_SOUND_VOICES = 'list_sound_voices';
// Not a documented public API: the hosted MCP server Codex and ChatGPT use for Sound, called with the ChatGPT sign-in.
const BASE_URL = 'https://chatgpt.com/backend-api';
const MCP_URL = `${BASE_URL}/ps/mcp`;
const MAX_PROMPT = 4000;
const MAX_LINE = 8000;
const MAX_LINES = 200;
const MAX_TAGS = 5;
const MAX_SECONDS = 180;
const MAX_VOICES = 20;
/** A signed clip state is a few hundred bytes per second of audio. */
export const MAX_STATE_BYTES = 16 * 1024 * 1024;
const MAX_WAV_BYTES = 50 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 300000;
const DOWNLOAD_TIMEOUT_MS = 120000;
const POLL_DEADLINE_MS = 15 * 60 * 1000;
const POLL_DEFAULT_MS = 5000;
const MAX_POLL_FAILURES = 3;
const DOWNLOAD_HOSTS = ['oaiusercontent.com', 'chatgpt.com', 'openai.com'];
const TASK_ID = /\b(?:ag|audiogen)_[a-f0-9]{32}\b/;
/** JSON-RPC codes the server answers with. */
const UNKNOWN_TOOL = -32001;

interface TimedText { start?: number; end?: number; throughout?: true }
export interface SoundRequest {
  /** Arguments every Sound call shares, in the server's own names. */
  body: Json;
  prompt: string;
  voice?: string;
  /** Path of an earlier clip to continue, unresolved. */
  extend?: string;
}
/** state is the signed file that lets a later call continue this clip. */
export interface GeneratedSound { wav: Buffer; state?: Buffer; seconds?: number }
export interface SoundVoice { id: string; description: string }

const TIMED_PROPERTIES = {
  start: { type: 'number', description: 'Seconds into the new audio.' },
  end: { type: 'number' },
};

export const GENERATE_SOUND_TOOL: DelegateToolInfo = {
  name: GENERATE_SOUND,
  // Lets Claude Code run it beside other calls of the same message instead of holding them back.
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  description: `Generate a WAV with ChatGPT Sound (the user's ChatGPT account, paid plans): sound effects, ambience, instrumental music, or speech with a voice from ${LIST_SOUND_VOICES}. No singing, artist imitation or voice cloning. It is saved under .unify/sounds, its path returned, and shown with a player in the chat (no ${SEND_MEDIA} needed). Can take minutes. After an error, do not try again unless the message says the request itself was wrong.`,
  inputSchema: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'What is heard: foreground and background sounds, mood, distance, reverb, how it starts and ends. For speech: delivery and setting.' },
      seconds: { type: 'number', minimum: 0.1, maximum: MAX_SECONDS, description: 'Length of the new audio, in tenths. For speech allow about 2.5 words a second.' },
      genres: { type: 'array', maxItems: MAX_TAGS, items: { type: 'string' } },
      instruments: { type: 'array', maxItems: MAX_TAGS, items: { type: 'string' } },
      keywords: { type: 'array', maxItems: MAX_TAGS, items: { type: 'string' }, description: 'Style cues.' },
      sections: {
        type: 'array',
        description: 'What happens when. Each needs start and end; leave both out for the whole clip.',
        items: { type: 'object', properties: { description: { type: 'string' }, ...TIMED_PROPERTIES }, required: ['description'] },
      },
      voice_id: { type: 'string', description: `Voice for speech, from ${LIST_SOUND_VOICES}. Needs transcript.` },
      transcript: {
        type: 'array',
        description: 'Spoken lines; directions go in brackets: "[quietly] Hello." Each needs start and end; leave both out for the whole clip.',
        items: { type: 'object', properties: { text: { type: 'string' }, ...TIMED_PROPERTIES }, required: ['text'] },
      },
      language: { type: 'string', description: 'Language of the speech.' },
      extend: { type: 'string', description: 'Path of an earlier generate_sound WAV to continue. Returns only the new part. Describe both parts in prompt.' },
      seed: { type: 'integer', minimum: 0, description: 'Reuse for similar takes.' },
      name: { type: 'string', description: 'Optional file name, no extension.' },
    },
    required: ['prompt', 'seconds'],
  },
};

export const LIST_SOUND_VOICES_TOOL: DelegateToolInfo = {
  name: LIST_SOUND_VOICES,
  description: `Find voices for speech in ${GENERATE_SOUND}: ids with descriptions, at most ${MAX_VOICES}.`,
  inputSchema: {
    type: 'object',
    properties: { search: { type: 'string', description: 'Words the voice should match, such as "warm older british". Best matches first.' } },
  },
};

/** Tools offered while a ChatGPT (Codex) account is connected. */
export const SOUND_TOOLS: DelegateToolInfo[] = [GENERATE_SOUND_TOOL, LIST_SOUND_VOICES_TOOL];

/** Validated generation options, or an error message for the agent. */
export function parseSoundRequest(args: Record<string, unknown>): SoundRequest | string {
  const prompt = text(args.prompt);
  if (!prompt) return '"prompt" is required.';
  if (prompt.length > MAX_PROMPT) return `"prompt" must be at most ${MAX_PROMPT} characters.`;
  if (typeof args.seconds !== 'number' || !Number.isFinite(args.seconds)) return '"seconds" is required.';
  const seconds = Math.round(args.seconds * 10) / 10;
  if (seconds < 0.1 || seconds > MAX_SECONDS) return `"seconds" must be from 0.1 to ${MAX_SECONDS}.`;

  const caption: Json = { description: prompt };
  for (const key of ['genres', 'instruments', 'keywords']) {
    const value = args[key];
    if (value === undefined || value === null) continue;
    if (!Array.isArray(value) || value.some(item => !text(item))) return `"${key}" must be a list of words.`;
    if (value.length > MAX_TAGS) return `Pass at most ${MAX_TAGS} ${key}.`;
    if (value.length) caption[key] = value.map(text);
  }
  if (text(args.language)) caption.language = text(args.language);

  const body: Json = { caption, seconds };
  const sections = timedRows(args.sections, 'sections', 'description', seconds);
  if (typeof sections === 'string') return sections;
  if (sections.length) body.sections = sections;
  const transcript = timedRows(args.transcript, 'transcript', 'text', seconds);
  if (typeof transcript === 'string') return transcript;
  if (transcript.length) body.transcript = transcript;
  if (args.seed !== undefined && args.seed !== null) {
    if (!Number.isSafeInteger(args.seed) || (args.seed as number) < 0) return '"seed" must be a whole number of 0 or more.';
    body.seed = args.seed;
  }

  const voice = text(args.voice_id);
  const extend = text(args.extend);
  if (voice && extend) return 'Pass "voice_id" or "extend", not both.';
  if (voice && !/^voice_[A-Za-z0-9_-]+$/.test(voice)) return `"voice_id" must be an id from ${LIST_SOUND_VOICES}.`;
  if (voice && !transcript.length) return '"voice_id" needs "transcript": the lines to speak.';
  return { body, prompt, ...(voice ? { voice } : {}), ...(extend ? { extend } : {}) };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Section or transcript rows with their times, or an error message. Rows without times cover the whole clip. */
function timedRows(value: unknown, key: string, field: string, seconds: number): (Json & TimedText)[] | string {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return `"${key}" must be a list.`;
  if (value.length > MAX_LINES) return `Pass at most ${MAX_LINES} ${key} rows.`;
  const rows: (Json & TimedText)[] = [];
  for (const raw of value as unknown[]) {
    const row = raw && typeof raw === 'object' ? raw as Json : {};
    const content = text(row[field]).replace(/\r\n?/g, '\n');
    if (!content) return `Every "${key}" row needs "${field}".`;
    if (content.length > MAX_LINE) return `A "${key}" row is longer than ${MAX_LINE} characters.`;
    const { start, end } = row;
    if (start === undefined && end === undefined) {
      rows.push({ [field]: content, throughout: true });
      continue;
    }
    if (typeof start !== 'number' || typeof end !== 'number' || start < 0 || end <= start || end > seconds) {
      return `"${key}" rows need start and end in seconds, in order and within the ${seconds} s of new audio.`;
    }
    rows.push({ [field]: content, start, end });
  }
  return rows;
}

/** Generates one clip with a Codex account's ChatGPT sign-in. state is the signed file of the clip to continue. */
export async function generateSound(auth: CodexAuth, request: SoundRequest, state?: Buffer): Promise<GeneratedSound> {
  let tool = 'sound.generate_audio';
  let args = request.body;
  if (request.voice) {
    tool = 'sound.extend_audio';
    args = { ...args, voice_id: request.voice };
  } else if (request.extend) {
    if (!state?.length) throw new Error('The clip to extend has no saved state.');
    tool = 'sound.extend_audio';
    args = { ...args, source_state: await uploadState(auth, state) };
  }
  const links = await finishedLinks(auth, await callSound(auth, tool, args));
  const wav = await download(links.wav, MAX_WAV_BYTES);
  if (wav.subarray(0, 4).toString('latin1') !== 'RIFF' || wav.subarray(8, 12).toString('latin1') !== 'WAVE') {
    throw new Error('Sound generation returned data that is not a WAV file.');
  }
  // The clip is what was asked for: a state file that cannot be fetched only means it cannot be extended later.
  const signed = links.state ? await download(links.state, MAX_STATE_BYTES).catch(() => undefined) : undefined;
  return { wav, state: signed, seconds: wavSeconds(wav) };
}

/** Catalog voices matching the search, best first; all words count, none is required. */
export async function listSoundVoices(auth: CodexAuth, search = ''): Promise<{ total: number; voices: SoundVoice[] }> {
  const result = await callSound(auth, 'sound.list_voices', { source: 'voicecaster' });
  if (result.isError) throw new Error(resultText(result) || 'The voice list could not be read.');
  const listed = resultData(result).voices;
  const voices = (Array.isArray(listed) ? listed as Json[] : [])
    .map(voice => ({ id: text(voice.voice_id), description: text(voice.description).replace(/\s+/g, ' ').slice(0, 300) }))
    .filter(voice => /^voice_[A-Za-z0-9_-]+$/.test(voice.id));
  const words = search.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const score = (voice: SoundVoice): number => {
    const found = new Set(voice.description.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
    return words.filter(word => found.has(word)).length;
  };
  const ranked = words.length
    ? voices.map(voice => ({ voice, score: score(voice) })).filter(item => item.score > 0).sort((a, b) => b.score - a.score).map(item => item.voice)
    : voices;
  return { total: voices.length, voices: ranked.slice(0, MAX_VOICES) };
}

/** Length of a PCM WAV, from its header. */
export function wavSeconds(bytes: Buffer): number | undefined {
  let rate = 0;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = bytes.subarray(at, at + 4).toString('latin1');
    const size = bytes.readUInt32LE(at + 4);
    if (id === 'fmt ' && at + 20 <= bytes.length) rate = bytes.readUInt32LE(at + 16);
    if (id === 'data') return rate ? Math.round(Math.min(size, bytes.length - at - 8) / rate * 10) / 10 : undefined;
    at += 8 + size + size % 2;
  }
  return undefined;
}

/** The clip's download links, polling while the server still works on it. A task error ends it: nothing is started twice. */
async function finishedLinks(auth: CodexAuth, first: Json): Promise<{ wav: string; state?: string }> {
  const deadline = Date.now() + POLL_DEADLINE_MS;
  let result = first;
  let taskId = '';
  let failures = 0;
  for (;;) {
    const data = resultData(result);
    const status = text(data.status);
    const message = resultText(result);
    if (status === 'blocked') throw new Error("Sound's content policy blocked this request.");
    if (result.isError || status === 'failed' || status === 'resource_exhausted') {
      throw new Error(`Sound generation failed: ${message || status || 'no reason given'}`);
    }
    const links = resultLinks(result);
    if (links) return links;
    taskId = text(data.task_id).match(TASK_ID)?.[0] || message.match(TASK_ID)?.[0] || taskId;
    if (!taskId) throw new Error(`Sound generation returned no audio. ${message}`.trim());
    const wait = Number(data.retry_after_seconds) * 1000 || POLL_DEFAULT_MS;
    if (Date.now() + wait > deadline) throw new Error('Sound generation is still running after 15 minutes. It may still finish in the ChatGPT account; do not start it again.');
    await new Promise(resolve => setTimeout(resolve, Math.min(Math.max(wait, 1000), 60000)));
    try {
      result = await callSound(auth, 'sound.get_audio_result', { task_id: taskId });
      failures = 0;
    } catch (error) {
      // A lost check says nothing about the clip itself, so a few are allowed.
      failures += 1;
      if (failures >= MAX_POLL_FAILURES) throw error;
    }
  }
}

/** WAV and state links of a finished task, told apart by type. */
function resultLinks(result: Json): { wav: string; state?: string } | undefined {
  let wav: string | undefined;
  let state: string | undefined;
  for (const block of contentBlocks(result)) {
    if (block.type !== 'resource_link') continue;
    const meta = block._meta && typeof block._meta === 'object' ? block._meta as Json : {};
    const url = text(meta['openai/downloadUrl']);
    if (!url) continue;
    if (text(block.mimeType).startsWith('audio/')) wav ||= url;
    else if (/\.dat$/i.test(text(block.name))) state ||= url;
  }
  return wav ? { wav, state } : undefined;
}

function contentBlocks(result: Json): Json[] {
  return Array.isArray(result.content) ? (result.content as unknown[]).filter((block): block is Json => !!block && typeof block === 'object') : [];
}

/** A result's text for the agent, without the signed links it may hold. */
function resultText(result: Json): string {
  return contentBlocks(result)
    .map(block => (block.type === 'text' ? text(block.text) : ''))
    .filter(Boolean)
    .join(' ')
    .replace(/https?:\/\/\S+/g, '(link)')
    .slice(0, 600);
}

/** A result's data: structuredContent, or the JSON some tools put in a text block. */
function resultData(result: Json): Json {
  if (result.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent as Json;
  for (const block of contentBlocks(result)) {
    if (block.type !== 'text' || !text(block.text).startsWith('{')) continue;
    try { return JSON.parse(text(block.text)) as Json; } catch { /* plain text */ }
  }
  return {};
}

async function callSound(auth: CodexAuth, name: string, args: Json): Promise<Json> {
  const response = await authorized(auth, MCP_URL, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  const body = await response.text();
  if (!response.ok) throw new Error(`ChatGPT Sound failed (HTTP ${response.status}): ${errorText(body)}`);
  const reply = rpcReply(body);
  if (!reply) throw new Error('ChatGPT Sound returned a response that could not be read.');
  if (reply.error && typeof reply.error === 'object') {
    const error = reply.error as Json;
    if (error.code === UNKNOWN_TOOL) throw new Error('This ChatGPT account does not have Sound. It needs a paid plan, and a workspace may have it turned off.');
    throw new Error(`ChatGPT Sound failed: ${text(error.message).slice(0, 600) || 'no reason given'}`);
  }
  return reply.result && typeof reply.result === 'object' ? reply.result as Json : {};
}

/** The JSON-RPC reply in a response, which comes as plain JSON or as an event stream. */
export function rpcReply(body: string): Json | undefined {
  const isReply = (value: unknown): value is Json => !!value && typeof value === 'object' && ('result' in value || 'error' in value);
  const candidates = [body, ...body.split(/\r?\n\r?\n/).map(event => event
    .split(/\r?\n/)
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trimStart())
    .join('\n'))];
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (isReply(parsed)) return parsed;
    } catch { /* not this one */ }
  }
  return undefined;
}

/** Uploads a clip's signed state the way Codex passes files to a hosted tool. */
async function uploadState(auth: CodexAuth, bytes: Buffer): Promise<Json> {
  const fileName = 'clip.dat';
  const created = await fileCall(auth, '/files', { file_name: fileName, file_size: bytes.length, use_case: 'codex' });
  const fileId = text(created.file_id);
  const uploadUrl = text(created.upload_url);
  if (!/^[A-Za-z0-9_-]+$/.test(fileId) || !uploadUrl.startsWith('https://')) throw new Error('The clip to extend could not be uploaded.');
  const uploaded = await fetch(uploadUrl, {
    method: 'PUT',
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    headers: { 'x-ms-blob-type': 'BlockBlob', ...(created.upload_headers as Record<string, string> | undefined) },
    body: new Uint8Array(bytes),
  });
  if (!uploaded.ok) throw new Error(`The clip to extend could not be uploaded (HTTP ${uploaded.status}).`);
  const deadline = Date.now() + 30000;
  for (;;) {
    const finished = await fileCall(auth, `/files/${fileId}/uploaded`, {});
    if (finished.status === 'success' && text(finished.download_url)) {
      return {
        download_url: finished.download_url,
        file_id: fileId,
        file_name: text(finished.file_name) || fileName,
        mime_type: text(finished.mime_type) || 'application/octet-stream',
      };
    }
    if (finished.status !== 'retry' || Date.now() > deadline) throw new Error(`The clip to extend could not be uploaded: ${text(finished.error_message) || text(finished.status) || 'no reason given'}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

async function fileCall(auth: CodexAuth, path: string, body: Json): Promise<Json> {
  const response = await authorized(auth, `${BASE_URL}${path}`, body);
  const reply = await response.text();
  if (!response.ok) throw new Error(`The clip to extend could not be uploaded (HTTP ${response.status}): ${errorText(reply)}`);
  try { return JSON.parse(reply) as Json; } catch { throw new Error('The clip to extend could not be uploaded.'); }
}

/** Posts JSON with the ChatGPT sign-in, refreshing it once after a 401 (which means nothing was started). */
async function authorized(auth: CodexAuth, url: string, body: Json): Promise<Response> {
  const send = (tokens: CodexTokens): Promise<Response> => fetch(url, {
    method: 'POST',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      ...codexHeaders(tokens),
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'X-OpenAI-Product-Sku': 'codex',
    },
    body: JSON.stringify(body),
  });
  const response = await send(await freshCodexTokens(auth.home));
  return response.status === 401 ? send(await freshCodexTokens(auth.home, { force: true })) : response;
}

/** Fetches a signed link. It carries its own access, so the ChatGPT sign-in is never sent with it, and it never appears in errors. */
async function download(link: string, limit: number): Promise<Buffer> {
  const url = URL.canParse(link) ? new URL(link) : undefined;
  if (url?.protocol !== 'https:' || !DOWNLOAD_HOSTS.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) {
    throw new Error('Sound generation returned a download link that is not from OpenAI.');
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS), redirect: 'error' });
  if (!response.ok) throw new Error(`The generated sound could not be downloaded (HTTP ${response.status}).`);
  const tooLarge = `The generated sound is larger than ${limit / 1024 / 1024} MB.`;
  if (Number(response.headers.get('content-length')) > limit) throw new Error(tooLarge);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > limit) throw new Error(tooLarge);
  return bytes;
}

/** The backend's error message, never more of the raw body than a short excerpt. */
function errorText(body: string): string {
  try {
    const parsed = JSON.parse(body) as Json;
    const error = parsed.error && typeof parsed.error === 'object' ? parsed.error as Json : parsed;
    const message = text(error.message) || text(parsed.detail);
    if (message) return message.slice(0, 500);
  } catch { /* not JSON */ }
  return body.trim().slice(0, 300) || '(empty response)';
}
