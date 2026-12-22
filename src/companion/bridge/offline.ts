/**
 * Glue between the connection and the offline pieces: overlays the waiting ops on the PC's state, replays the saved
 * copy on a cold start, queues what may wait, and hides media that cannot load. Must not import renderer stores: the
 * connection loads before setBridge.
 */
import type { CompanionOutboxOp, PairPayload } from '../../main/companion/protocol';
import type { SidebarHostMessage, SidebarTimelineItem, SidebarWebviewMessage } from '../../renderer/protocol';
import { findItem, projectKey, reflectsTodoChange } from '../../renderer/screens/todo/items';
import { flushMailbox, scheduleMailbox, startMailbox, wipeMailbox } from './mailbox';
import {
  fieldsOf, mailboxKeys, offlinePosts, opChatId, overlayScheduled, overlaySessions, sanitizeSaved, todoChangeOf,
  type StoredOp,
} from './offlineCore';
import {
  clearStore, loadStore, recordGlobal, recordWelcome, savedBoards, type SavedCopy,
} from './offlineStore';
import { addOp, clearOutbox, loadOutbox, markExposed, onOutboxChange, ops, recent, settleRecent } from './outbox';

/** Keeps one `outbox` frame under the PC's limit (maxPayload), which older versions had at 15 MB. */
const frameChars = 10_000_000;

type Emit = (message: SidebarHostMessage) => void;
type Message<T> = Extract<SidebarHostMessage, { type: T }>;

let emit: Emit = () => undefined;
let sessions: Message<'sessionState'> | undefined;
let scheduled: Message<'scheduledPromptsState'> | undefined;
const running = new Set<string>();
/** Saved chats shown from the copy, until the PC's live state replaces them. */
let replayed: SavedCopy['chats'] = [];

const waiting = (): StoredOp[] => [...recent(), ...ops()];

function overlaid(message: SidebarHostMessage): SidebarHostMessage {
  if (message.type === 'sessionState') return { ...message, sessions: overlaySessions(message.sessions, waiting()) };
  if (message.type === 'scheduledPromptsState') return { ...message, prompts: overlayScheduled(message.prompts, waiting()) };
  return message;
}

/** Acked ops the PC's own state now shows no longer need overlaying. */
function settleShown(message: SidebarHostMessage): void {
  if (message.type === 'todoState') {
    settleRecent(op => {
      const change = todoChangeOf(op);
      return !!change && reflectsTodoChange(message.boards, change);
    });
  } else if (message.type === 'sessionState') {
    settleRecent(op => {
      const found = message.sessions.find(session => session.id === opChatId(op));
      if (op.message.type === 'newSession') return !!found;
      if (op.message.type === 'deleteSession') return !found;
      return op.message.type === 'renameSession' && found?.name === fieldsOf(op).name;
    });
  } else if (message.type === 'scheduledPromptsState') {
    settleRecent(op => op.message.type === 'cancelScheduledPrompt' && !message.prompts.some(prompt => prompt.id === fieldsOf(op).id));
  }
}

/** Every host message on its way to the renderer. */
export function toRenderer(message: SidebarHostMessage): void {
  if (message.type === 'sessionState') sessions = message;
  if (message.type === 'scheduledPromptsState') scheduled = message;
  if (message.type === 'runState') {
    if (message.state === 'idle') running.delete(message.sessionId);
    else running.add(message.sessionId);
  }
  settleShown(message);
  emit(overlaid(message));
}

export function setEmitter(next: Emit): void {
  emit = next;
}

onOutboxChange(() => {
  if (sessions || ops().length) emit(overlaid(sessions ?? { type: 'sessionState', sessions: [] }));
  if (scheduled) emit(overlaid(scheduled));
});

/** A lost PC cannot finish anything, so nothing keeps spinning. */
export function settleRunning(): void {
  for (const sessionId of [...running]) toRenderer({ type: 'runState', sessionId, state: 'idle' });
  if (ops().length) scheduleMailbox();
}

function isRequest(message: SidebarHostMessage): message is Message<'approvalRequest'> | Message<'questionRequest'> {
  return message.type === 'approvalRequest' || message.type === 'questionRequest';
}

function replay(copy: SavedCopy): void {
  const globals = sanitizeSaved(copy.globals);
  const shown = new Set<string>();
  for (const message of globals) {
    if (isRequest(message)) continue;
    toRenderer(message.type === 'runState' ? { type: 'runState', sessionId: message.sessionId, state: 'idle' } : message);
  }
  replayed = copy.chats.map(chat => ({ ...chat, messages: sanitizeSaved(chat.messages) }));
  for (const chat of replayed) {
    for (const message of chat.messages) {
      toRenderer(message);
      if (message.type === 'timelineState') for (const item of message.timeline) shown.add(item.id);
      if (message.type === 'approvalRequest') shown.add(`approval:${message.id}`);
      if (message.type === 'questionRequest') shown.add(`question:${message.id}`);
    }
  }
  for (const message of globals) {
    if (!isRequest(message)) continue;
    if (!shown.has(`${message.type === 'approvalRequest' ? 'approval' : 'question'}:${message.id}`)) toRenderer(message);
  }
  // No saved state yet: waiting ops still need to show.
  if (!sessions && ops().length) toRenderer({ type: 'sessionState', sessions: [] });
}

const answered = (item: SidebarTimelineItem): boolean => (item.kind !== 'approval' && item.kind !== 'question') || item.status !== 'pending';

/** Before the live snapshot: saved chats drop their open requests, which the PC re-sends if they still stand. */
export function applyWelcome(snapshot: SidebarHostMessage[], mediaBase: string): void {
  for (const chat of replayed) {
    for (const message of chat.messages) {
      if (message.type !== 'timelineState') continue;
      toRenderer({ ...message, timeline: message.timeline.filter(answered), reset: true });
    }
  }
  replayed = [];
  recordWelcome(snapshot, mediaBase);
}

/** The waiting ops as `outbox` frames, oldest first; they count as having left the phone. */
export function outboxFrames(): CompanionOutboxOp[][] {
  const list = ops();
  if (!list.length) return [];
  void markExposed(list.map(op => op.id));
  const frames: CompanionOutboxOp[][] = [[]];
  let size = 0;
  for (const { id, at, message } of list) {
    const length = JSON.stringify(message).length;
    if (size + length > frameChars && frames[frames.length - 1].length) {
      frames.push([]);
      size = 0;
    }
    frames[frames.length - 1].push({ id, at, message });
    size += length;
  }
  return frames;
}

function isLeaf(project: string, itemId: string): boolean {
  const board = savedBoards().find(candidate => projectKey(candidate.project) === projectKey(project));
  const item = board?.sections.map(section => findItem(section.items, itemId)).find(Boolean);
  return !item?.children.length;
}

/** Keeps a post for later; false when this kind of post cannot wait. */
export function queuePost(message: SidebarWebviewMessage): boolean {
  if (!(message.type in offlinePosts)) return false;
  addOp(message, isLeaf);
  return true;
}

/** Loads what was kept for this pairing and shows it. `current` says whether this pairing is still the wanted one. */
export async function restore(pair: PairPayload, current: () => boolean, onlineAt: (time: number | undefined, mediaBase: string) => void, unreachable: () => boolean): Promise<void> {
  const owner = mailboxKeys(pair.t).then(keys => keys.id);
  await loadOutbox(owner);
  const copy = await loadStore(await owner);
  if (!current()) return;
  onlineAt(copy.lastOnlineAt, copy.mediaBase);
  replay(copy);
  startMailbox(pair.r, pair.t, unreachable);
}

export function resetSession(): void {
  sessions = undefined;
  scheduled = undefined;
  running.clear();
  replayed = [];
}

/** "Forget this PC": the waiting ops, the saved copies and the relay box all go. */
export function forgetEverything(): void {
  wipeMailbox();
  void clearOutbox();
  void clearStore();
  resetSession();
  emit({ type: 'sessionState', sessions: [] });
  emit({ type: 'todoState', boards: [] });
  emit({ type: 'scheduledPromptsState', prompts: [] });
}

export { flushMailbox, recordGlobal, scheduleMailbox };

/* Media from the PC cannot load while it is off: a quiet box instead of a broken image. */
const placeholder = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="120" rx="8" fill="#808080" fill-opacity=".14"/><g fill="none" stroke="#808080" stroke-width="3" stroke-linejoin="round"><rect x="58" y="42" width="44" height="36" rx="5"/><path d="M62 72l12-12 8 8 6-5 10 9"/></g></svg>')}`;

export function watchMedia(offline: () => boolean): void {
  document.addEventListener('error', event => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !offline() || !/^https?:.*\/[0-9a-f]{64}\?token=/.test(image.src)) return;
    image.dataset.offlineSrc = image.src;
    image.src = placeholder;
  }, true);
}

export function restoreMedia(): void {
  for (const image of document.querySelectorAll<HTMLImageElement>('img[data-offline-src]')) {
    image.src = image.dataset.offlineSrc!;
    delete image.dataset.offlineSrc;
  }
}
