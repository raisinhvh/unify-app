/**
 * What stays readable while the PC is off: the latest global state and the most recent chats, saved as the raw host
 * messages (media URLs are rewritten on the way out, since the tunnel changes) and replayed on a cold start.
 */
import { createSignal } from 'solid-js';
import type { SidebarHostMessage, SidebarSession } from '../../renderer/protocol';
import type { TodoBoard } from '@engine/sidebar/view';
import { idbDelete, idbGet, idbKeys, idbSet } from './idb';

const savedKey = 'saved';
const chatPrefix = 'chat:';
const recentChats = 15;
const keptChats = 25;
const perRequest = 20;

/** Replayed in this order (main/companion/cache.ts snapshotTypes); one of each is kept. */
const globalTypes = [
  'sessionState',
  'accountState',
  'accountsState',
  'usageState',
  'agentRoster',
  'approvalState',
  'modelState',
  'slashCommandsState',
  'scheduledPromptsState',
  'subagentProfilesState',
  'toolpacksState',
  'instructionsState',
  'customizeState',
  'syncState',
  'unifyFeaturesState',
  'githubState',
  'todoState',
];

interface SavedState {
  owner: string;
  globals: Record<string, SidebarHostMessage>;
  mediaBase: string;
  lastOnlineAt?: number;
}

export interface SavedChat {
  chatId: string;
  updatedAt: number;
  messages: SidebarHostMessage[];
}

let state: SavedState | undefined;
/** chat id -> the session's updatedAt when its copy was asked for */
const [chats, setChats] = createSignal<ReadonlyMap<string, number>>(new Map());
const asked = new Map<string, number>();
const opened = new Set<string>();
let saveTimer: number | undefined;
let chatTimer: number | undefined;
let sender: ((chatIds: string[]) => boolean) | undefined;
let writes: Promise<void> = Promise.resolve();

export const hasSavedChat = (chatId: string): boolean => chats().has(chatId);

function write(work: () => Promise<void>): void {
  writes = writes.then(work).catch(error => console.warn('[companion] could not save for offline', error));
}

export function saveNow(): void {
  window.clearTimeout(saveTimer);
  saveTimer = undefined;
  const snapshot = state;
  if (snapshot) write(() => idbSet(savedKey, snapshot));
}

function scheduleSave(): void {
  saveTimer ??= window.setTimeout(saveNow, 1000);
}

function keyOf(message: SidebarHostMessage): string | undefined {
  const routed = message as { sessionId?: string; id?: string };
  if (globalTypes.includes(message.type)) return message.type;
  if (message.type === 'runState') return `run:${routed.sessionId}`;
  if (message.type === 'queueState') return `queue:${routed.sessionId}`;
  if (message.type === 'approvalRequest' || message.type === 'questionRequest') return `${message.type}:${routed.id}`;
  return undefined;
}

export function savedSessions(): SidebarSession[] {
  const message = state?.globals.sessionState;
  return message?.type === 'sessionState' ? message.sessions : [];
}

export function savedBoards(): TodoBoard[] {
  const message = state?.globals.todoState;
  return message?.type === 'todoState' ? message.boards : [];
}

function dropChat(chatId: string): void {
  if (!chats().has(chatId)) return;
  const next = new Map(chats());
  next.delete(chatId);
  setChats(next);
  write(() => idbDelete(chatPrefix + chatId));
}

export function recordGlobal(message: SidebarHostMessage): void {
  if (!state) return;
  if (message.type === 'sessionDeleted') {
    opened.delete(message.sessionId);
    dropChat(message.sessionId);
    return;
  }
  if (message.type === 'approvalResolved' || message.type === 'questionResolved') {
    delete state.globals[`${message.type === 'approvalResolved' ? 'approvalRequest' : 'questionRequest'}:${message.id}`];
    scheduleSave();
    return;
  }
  const key = keyOf(message);
  if (!key) return;
  state.globals[key] = message;
  scheduleSave();
  if (message.type === 'sessionState') {
    const present = new Set(message.sessions.map(session => session.id));
    for (const chatId of chats().keys()) if (!present.has(chatId)) dropChat(chatId);
    scheduleChats();
  }
  // A turn that just ended is worth a fresh copy even when the chat's time did not move.
  if (message.type === 'runState' && message.state === 'idle' && asked.has(message.sessionId)) {
    asked.delete(message.sessionId);
    if (chats().has(message.sessionId)) setChats(new Map(chats()).set(message.sessionId, -1));
    scheduleChats();
  }
}

/** A welcome replaces everything about runs, queues and open requests. */
export function recordWelcome(snapshot: SidebarHostMessage[], mediaBase: string): void {
  if (!state) return;
  for (const key of Object.keys(state.globals)) {
    if (/^(run|queue|approvalRequest|questionRequest):/.test(key)) delete state.globals[key];
  }
  state.mediaBase = mediaBase;
  state.lastOnlineAt = Date.now();
  asked.clear();
  for (const message of snapshot) recordGlobal(message);
  scheduleSave();
}

export function noteOnline(time: number): void {
  if (!state) return;
  state.lastOnlineAt = time;
  scheduleSave();
}

/** Asks for copies of the recent and opened chats that changed since the saved ones. */
function requestChats(): void {
  chatTimer = undefined;
  if (!sender) return;
  const sessions = [...savedSessions()].sort((first, second) => (second.updatedAt ?? 0) - (first.updatedAt ?? 0));
  const wanted = sessions.filter((session, index) => index < recentChats || opened.has(session.id));
  const stale = wanted
    .filter(session => {
      const time = session.updatedAt ?? 0;
      return chats().get(session.id) !== time && asked.get(session.id) !== time;
    })
    // Opened chats first: they are the ones most likely to be read again.
    .sort((first, second) => Number(opened.has(second.id)) - Number(opened.has(first.id)))
    .slice(0, perRequest);
  if (!stale.length || !sender(stale.map(session => session.id))) return;
  for (const session of stale) asked.set(session.id, session.updatedAt ?? 0);
}

function scheduleChats(): void {
  chatTimer ??= window.setTimeout(requestChats, 2500);
}

export function startChatCopies(send: (chatIds: string[]) => boolean): void {
  sender = send;
  scheduleChats();
}

export function watchChat(chatId: string): void {
  opened.add(chatId);
  scheduleChats();
}

export function saveChat(chatId: string, messages: SidebarHostMessage[]): void {
  if (!state) return;
  const session = savedSessions().find(item => item.id === chatId);
  if (!session) return;
  const updatedAt = asked.get(chatId) ?? session.updatedAt ?? 0;
  const next = new Map(chats()).set(chatId, updatedAt);
  const owner = state.owner;
  write(() => idbSet(chatPrefix + chatId, { chatId, updatedAt, messages, owner }));
  const excess = [...next].sort((first, second) => first[1] - second[1]).slice(0, Math.max(0, next.size - keptChats));
  for (const [id] of excess) {
    next.delete(id);
    write(() => idbDelete(chatPrefix + id));
  }
  setChats(next);
}

async function wipeKeys(): Promise<void> {
  await idbDelete(savedKey);
  for (const key of await idbKeys()) if (key.startsWith(chatPrefix)) await idbDelete(key);
}

export interface SavedCopy {
  globals: SidebarHostMessage[];
  chats: SavedChat[];
  mediaBase: string;
  lastOnlineAt?: number;
}

/** Opens the copies kept for this pairing; another PC's are dropped. */
export async function loadStore(owner: string): Promise<SavedCopy> {
  await writes;
  if (state && state.owner !== owner) state = undefined;
  const stored = await idbGet<SavedState>(savedKey);
  if (stored && stored.owner !== owner) await wipeKeys();
  state = stored?.owner === owner ? stored : state ?? { owner, globals: {}, mediaBase: '' };
  const loaded: SavedChat[] = [];
  for (const key of await idbKeys()) {
    if (!key.startsWith(chatPrefix)) continue;
    const chat = await idbGet<SavedChat & { owner: string }>(key);
    if (chat?.owner === owner) loaded.push(chat);
  }
  setChats(new Map(loaded.map(chat => [chat.chatId, chat.updatedAt])));
  const { globals } = state;
  const ordered = [
    ...globalTypes.map(type => globals[type]),
    ...Object.keys(globals).filter(key => key.startsWith('run:')).map(key => globals[key]),
    ...Object.keys(globals).filter(key => key.startsWith('queue:')).map(key => globals[key]),
    ...Object.keys(globals).filter(key => /^(approval|question)Request:/.test(key)).map(key => globals[key]),
  ].filter((message): message is SidebarHostMessage => !!message);
  return {
    globals: ordered,
    chats: loaded,
    mediaBase: state.mediaBase,
    lastOnlineAt: state.lastOnlineAt,
  };
}

export async function clearStore(): Promise<void> {
  window.clearTimeout(saveTimer);
  window.clearTimeout(chatTimer);
  saveTimer = undefined;
  chatTimer = undefined;
  sender = undefined;
  state = undefined;
  setChats(new Map());
  asked.clear();
  opened.clear();
  write(wipeKeys);
  await writes;
}

window.addEventListener('pagehide', saveNow);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveNow();
});
