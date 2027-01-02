/**
 * Creatives data adapter: the only place the Creatives screen talks to the engine (types in @engine/creatives/types).
 *
 *   creativesOpen, creativeStart, creativeNote, ...   → creativeReply (matched by requestId)
 *   creativeChanged, creativeEdited, creativeSceneMotion, creativeMaking, creativeExporting, creativeRemoved,
 *   creativeProcesses arrive by themselves once the screen was opened
 *
 * In vite dev the mock (dev/mockCreatives.ts) answers the same messages.
 */
import type {
  CreativePush,
  CreativeReply,
  CreativeReplyData,
  CreativeRequest,
} from '@engine/creatives/types';
import { post } from '../../bridge';
import type { SidebarWebviewMessage } from '../../protocol';
import { onHostMessage } from '../../store';

type RequestType = CreativeRequest['type'];
type RequestFields<Type extends RequestType> = Omit<Extract<CreativeRequest, { type: Type }>, 'type'>;
type ReplyData<Type extends RequestType> = Type extends keyof CreativeReplyData ? CreativeReplyData[Type] : void;

const defaultTimeout = 20_000;

/** Requests that wait for Blender or for the user to answer a file picker; 0 waits for as long as it takes. */
const timeouts: Partial<Record<RequestType, number>> = {
  creativesOpen: 60_000,
  creativeStart: 120_000,
  creativeAddImage: 0,
  creativeExport: 0,
  creativeChooseBlender: 0,
  creativeInstallVideo: 0,
};

const pending = new Map<string, (reply: CreativeReply) => void>();
const pushListeners = new Set<(push: CreativePush) => void>();
let nextId = 0;

onHostMessage(raw => {
  const message = raw as unknown as CreativeReply | CreativePush;
  switch (message.type) {
    case 'creativeReply': {
      const settle = message.requestId ? pending.get(message.requestId) : undefined;
      settle?.(message);
      break;
    }
    case 'creativeChanged':
    case 'creativeEdited':
    case 'creativeSceneMotion':
    case 'creativeMaking':
    case 'creativeExporting':
    case 'creativeRemoved':
    case 'creativeProcesses':
      for (const listener of pushListeners) listener(message);
      break;
  }
});

export function onCreativePush(listener: (push: CreativePush) => void): () => void {
  pushListeners.add(listener);
  return () => pushListeners.delete(listener);
}

/** Sends one request. Rejects with the engine's message, or when it does not answer. */
export function creativeRequest<Type extends RequestType>(
  type: Type,
  fields: RequestFields<Type>,
): Promise<ReplyData<Type>> {
  const requestId = `creatives:${Date.now()}:${nextId++}`;
  const timeout = timeouts[type] ?? defaultTimeout;
  return new Promise((resolve, reject) => {
    const timer = timeout
      ? window.setTimeout(() => {
        pending.delete(requestId);
        reject(new Error('Unify did not answer. Try again.'));
      }, timeout)
      : undefined;
    pending.set(requestId, reply => {
      pending.delete(requestId);
      window.clearTimeout(timer);
      if (reply.ok) resolve(reply.data as ReplyData<Type>);
      else reject(new Error(reply.message));
    });
    post({
      type,
      requestId,
      ...fields,
    } as unknown as SidebarWebviewMessage);
  });
}
