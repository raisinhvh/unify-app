/**
 * Pure parts of the phone's offline support: what may wait, how waiting ops squash and overlay the PC's state, how a
 * saved copy is made harmless, and the relay mailbox encryption (main/companion/protocol.ts "Outbox", "Mailbox").
 * No DOM and no storage here, so test/companion-outbox.test.mjs can load it in Node.
 */
import type {
  COMPANION_OFFLINE_POSTS,
  CompanionMailboxBox,
  CompanionOutboxOp,
} from '../../main/companion/protocol';
import type {
  SidebarHostMessage,
  SidebarScheduledPrompt,
  SidebarSession,
  SidebarWebviewMessage,
} from '../../renderer/protocol';
import { projectKey, type TodoChange } from '../../renderer/screens/todo/items';

export type OfflinePost = (typeof COMPANION_OFFLINE_POSTS)[number];

/** Mirrors COMPANION_OFFLINE_POSTS; a Record so a missing name is a compile error. */
export const offlinePosts: Record<OfflinePost, true> = {
  todoTick: true,
  todoAdd: true,
  todoRemove: true,
  todoClearDone: true,
  todoReport: true,
  sendPrompt: true,
  newSession: true,
  renameSession: true,
  deleteSession: true,
  cancelScheduledPrompt: true,
};

/** `exposed`: this op has left the phone (PC socket or relay), so it may already have run and must not be squashed. */
export type StoredOp = CompanionOutboxOp & { exposed?: boolean };

/** Every field any waiting post can carry. */
export interface OpFields {
  type: string;
  chatId?: string;
  sessionId?: string;
  id?: string;
  name?: string;
  prompt?: string;
  images?: { name: string; mimeType: string; data: string }[];
  project?: unknown;
  sectionId?: string;
  itemId?: string;
  done?: boolean;
  text?: string;
}

export const fieldsOf = (op: CompanionOutboxOp): OpFields => op.message as unknown as OpFields;

/** The chat a waiting op belongs to. */
export function opChatId(op: CompanionOutboxOp): string | undefined {
  const message = fieldsOf(op);
  if (message.type === 'sendPrompt') return message.chatId;
  if (message.type === 'newSession') return message.id;
  if (message.type === 'renameSession' || message.type === 'deleteSession') return message.sessionId;
  return undefined;
}

export function todoChangeOf(op: CompanionOutboxOp): TodoChange | undefined {
  return op.message.type.startsWith('todo') ? op.message as unknown as TodoChange : undefined;
}

const sameProject = (first: unknown, second: unknown): boolean => projectKey(String(first)) === projectKey(String(second));

/** The waiting ops after the user does `next`: pointless pairs vanish, but only among ops that never left the phone. */
export function squash(ops: readonly StoredOp[], next: StoredOp, isLeaf: (project: string, itemId: string) => boolean): StoredOp[] {
  const message = fieldsOf(next);
  const appended = [...ops, next];
  const without = (drop: (op: StoredOp) => boolean): StoredOp[] => ops.filter(op => !drop(op));

  switch (message.type) {
    case 'todoTick': {
      for (let index = ops.length - 1; index >= 0; index -= 1) {
        const earlier = fieldsOf(ops[index]);
        if (!earlier.type.startsWith('todo') || !sameProject(earlier.project, message.project)) continue;
        if (earlier.type === 'todoClearDone') break;
        if (earlier.sectionId !== message.sectionId) continue;
        const sameItem = earlier.itemId === message.itemId;
        if (sameItem && earlier.type === 'todoTick') {
          if (ops[index].exposed) break;
          if (earlier.done === message.done) return [...ops];
          const rest = without(op => op === ops[index]);
          return isLeaf(String(message.project), message.itemId!) ? rest : [...rest, next];
        }
        if (sameItem) break;
        // A tick on a parent in between may cover this item, so the order has to stay.
        if (earlier.type === 'todoTick' && !isLeaf(String(message.project), earlier.itemId!)) break;
      }
      return appended;
    }
    case 'todoRemove': {
      if (!message.itemId) return appended;
      const added = ops.find(op => {
        const earlier = fieldsOf(op);
        return earlier.type === 'todoAdd' && earlier.itemId === message.itemId;
      });
      if (!added || added.exposed) return appended;
      return without(op => op.message.type.startsWith('todo') && fieldsOf(op).itemId === message.itemId);
    }
    case 'todoClearDone': {
      const last = [...ops].reverse().find(op => op.message.type.startsWith('todo') && sameProject(fieldsOf(op).project, message.project));
      return last && !last.exposed && last.message.type === 'todoClearDone' ? [...ops] : appended;
    }
    case 'renameSession': {
      const earlier = ops.find(op => !op.exposed && op.message.type === 'renameSession' && opChatId(op) === message.sessionId);
      if (!earlier) return appended;
      return ops.map(op => (op === earlier ? { ...op, at: next.at, message: next.message } : op));
    }
    case 'deleteSession': {
      const chatId = message.sessionId;
      if (ops.some(op => !op.exposed && op.message.type === 'newSession' && opChatId(op) === chatId)) {
        return without(op => opChatId(op) === chatId);
      }
      if (ops.some(op => !op.exposed && op.message.type === 'deleteSession' && opChatId(op) === chatId)) return [...ops];
      return [
        ...without(op => !op.exposed && opChatId(op) === chatId && (op.message.type === 'renameSession' || op.message.type === 'sendPrompt')),
        next,
      ];
    }
    case 'cancelScheduledPrompt':
      return ops.some(op => !op.exposed && op.message.type === message.type && fieldsOf(op).id === message.id) ? [...ops] : appended;
    default:
      return appended;
  }
}

export function ack(ops: readonly StoredOp[], ids: readonly string[]): { kept: StoredOp[]; done: StoredOp[] } {
  const acked = new Set(ids);
  return {
    kept: ops.filter(op => !acked.has(op.id)),
    done: ops.filter(op => acked.has(op.id)),
  };
}

/** Same id, new text. */
export function editPrompt(ops: readonly StoredOp[], id: string, prompt: string): StoredOp[] {
  return ops.map(op => (op.id === id ? { ...op, message: { ...op.message, prompt } as SidebarWebviewMessage } : op));
}

/** The PC's chat list with the waiting new chats, renames and deletions applied. */
export function overlaySessions(sessions: SidebarSession[], ops: readonly CompanionOutboxOp[]): SidebarSession[] {
  let result = sessions;
  for (const op of ops) {
    const message = fieldsOf(op);
    const chatId = opChatId(op);
    if (message.type === 'newSession') {
      if (result.some(session => session.id === chatId)) continue;
      result = [{
        id: chatId!,
        name: 'New chat',
        project: message.project as SidebarSession['project'],
        updatedAt: op.at,
        messageCount: 0,
      }, ...result];
    } else if (message.type === 'renameSession') {
      result = result.map(session => (session.id === chatId ? { ...session, name: message.name! } : session));
    } else if (message.type === 'deleteSession') {
      result = result.filter(session => session.id !== chatId);
    } else if (message.type === 'sendPrompt') {
      result = result.map(session => (session.id === chatId ? { ...session, updatedAt: Math.max(op.at, session.updatedAt ?? 0) } : session));
    }
  }
  return result;
}

export function overlayScheduled(prompts: SidebarScheduledPrompt[], ops: readonly CompanionOutboxOp[]): SidebarScheduledPrompt[] {
  const cancelled = new Set(ops.filter(op => op.message.type === 'cancelScheduledPrompt').map(op => fieldsOf(op).id));
  return cancelled.size ? prompts.filter(prompt => !cancelled.has(prompt.id)) : prompts;
}

function settle(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(settle);
  if (!value || typeof value !== 'object') return value;
  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(source)) result[key] = settle(item);
  if (result.state === 'running' || result.state === 'starting') result.state = 'messages' in result ? 'stopped' : 'cancelled';
  if (result.status === 'pending' && (result.kind === 'media' || result.type === 'mediaMessage')) result.status = 'failed';
  return result;
}

/** A saved copy with nothing left spinning: the PC that was doing the work is not there to finish it. */
export function sanitizeSaved(messages: readonly SidebarHostMessage[]): SidebarHostMessage[] {
  const result: SidebarHostMessage[] = [];
  for (const message of messages) {
    if (message.type === 'jobState' || message.type === 'backgroundProcesses') continue;
    if (message.type === 'agentRoster') {
      result.push({ ...message, agents: message.agents.map(agent => ({ ...agent, state: 'idle' as const })) });
      continue;
    }
    // A live browser card would wait for the PC forever.
    const still = message.type === 'timelineState'
      ? { ...message, timeline: message.timeline.filter(item => item.kind !== 'browser') }
      : message;
    result.push(settle(still) as SidebarHostMessage);
  }
  return result;
}

/* Relay mailbox */

export const mailboxLimit = 10_000_000;
const authPrefix = 'unify-mailbox-auth:';
const idPrefix = 'unify-mailbox:';
const keyPrefix = 'unify-mailbox-key:';

export function base64url(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let start = 0; start < bytes.length; start += 0x8000) {
    parts.push(String.fromCharCode(...bytes.subarray(start, start + 0x8000)));
  }
  return btoa(parts.join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function sha256(text: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

export interface MailboxKeys {
  auth: string;
  id: string;
  key: CryptoKey;
}

export async function mailboxKeys(token: string): Promise<MailboxKeys> {
  const auth = base64url(await sha256(authPrefix + token));
  return {
    auth,
    id: base64url(await sha256(idPrefix + auth)),
    key: await crypto.subtle.importKey('raw', await sha256(keyPrefix + token), 'AES-GCM', false, ['encrypt', 'decrypt']),
  };
}

export async function sealBox(key: CryptoKey, ops: readonly StoredOp[]): Promise<string> {
  const box: CompanionMailboxBox = {
    v: 1,
    ops: ops.map(({ id, at, message }) => ({ id, at, message })),
  };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(box))));
  const body = new Uint8Array(iv.length + sealed.length);
  body.set(iv);
  body.set(sealed, iv.length);
  return base64url(body);
}

export async function openBox(key: CryptoKey, body: string): Promise<CompanionMailboxBox> {
  const bytes = fromBase64url(body);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12));
  return JSON.parse(new TextDecoder().decode(plain)) as CompanionMailboxBox;
}
