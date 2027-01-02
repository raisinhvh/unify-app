/**
 * Scheduler data adapter: the only place the Scheduler screen talks to the engine (types in @engine/scheduler/types).
 *
 *   schedulerOpen, schedulerSave, schedulerRun, ...   are answered by schedulerReply (matched by requestId)
 *   schedulerChanged, schedulerRemoved                arrive by themselves
 *
 * In vite dev the mock (dev/mockScheduler.ts) answers the same messages.
 */
import type {
  SchedulerPush,
  SchedulerReply,
  SchedulerReplyData,
  SchedulerRequest,
} from '@engine/scheduler/types';
import { post } from '../../bridge';
import type { SidebarWebviewMessage } from '../../protocol';
import { onHostMessage } from '../../store';

type RequestType = SchedulerRequest['type'];
type RequestFields<Type extends RequestType> = Omit<Extract<SchedulerRequest, { type: Type }>, 'type'>;
type ReplyData<Type extends RequestType> = Type extends keyof SchedulerReplyData ? SchedulerReplyData[Type] : void;

const timeout = 20_000;

const pending = new Map<string, (reply: SchedulerReply) => void>();
const pushListeners = new Set<(push: SchedulerPush) => void>();
let nextId = 0;

onHostMessage(raw => {
  const message = raw as unknown as SchedulerReply | SchedulerPush;
  switch (message.type) {
    case 'schedulerReply': {
      const settle = message.requestId ? pending.get(message.requestId) : undefined;
      settle?.(message);
      break;
    }
    case 'schedulerChanged':
    case 'schedulerRemoved':
      for (const listener of pushListeners) listener(message);
      break;
  }
});

export function onSchedulerPush(listener: (push: SchedulerPush) => void): () => void {
  pushListeners.add(listener);
  return () => pushListeners.delete(listener);
}

/** Sends one request. Rejects with the engine's message, or when it does not answer. */
export function schedulerRequest<Type extends RequestType>(
  type: Type,
  fields: RequestFields<Type>,
): Promise<ReplyData<Type>> {
  const requestId = `scheduler:${Date.now()}:${nextId++}`;
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(requestId);
      reject(new Error('Unify did not answer. Try again.'));
    }, timeout);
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
