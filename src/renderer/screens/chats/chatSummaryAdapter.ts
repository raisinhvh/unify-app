/**
 * Chat summary data adapter: the only place the chat summary popover (ChatSummary.tsx) talks to the engine
 * (types in @engine/unify/requests/stats).
 *
 *   chatStats   → chatStatsState   (or chatStatsError)
 *
 * The engine reads the same cached usage log as the Stats screen, so asking again is cheap; the popover asks when it
 * opens, every 10 s while it stays open, and when the chat's run goes back to idle.
 * In vite dev the mock bridge (dev/mockBridge.ts) answers the same message, so there is no local mock here.
 */
import { post } from '../../bridge';
import { onHostMessage } from '../../store';
import type { SidebarWebviewMessage } from '../../protocol';
import type { ChatUsage, ChatUsageReply } from '@engine/unify/requests/stats';

const pending = new Map<string, (reply: ChatUsageReply) => void>();
let nextId = 0;

onHostMessage(raw => {
  const message = raw as unknown as ChatUsageReply;
  if (message.type !== 'chatStatsState' && message.type !== 'chatStatsError') return;
  if (!message.requestId || !pending.has(message.requestId)) return;
  pending.get(message.requestId)!(message);
  pending.delete(message.requestId);
});

function request(chatId: string, timeout = 8000): Promise<ChatUsageReply | undefined> {
  const requestId = `chatStats:${Date.now()}:${nextId++}`;
  return new Promise(resolve => {
    const timer = window.setTimeout(() => {
      pending.delete(requestId);
      resolve(undefined);
    }, timeout);
    pending.set(requestId, reply => {
      window.clearTimeout(timer);
      resolve(reply);
    });
    post({
      type: 'chatStats',
      requestId,
      chatId,
    } as unknown as SidebarWebviewMessage);
  });
}

/** Asks the engine for one chat's usage. Throws with the engine's message, or when it does not answer. */
export async function fetchChatUsage(chatId: string): Promise<ChatUsage> {
  const reply = await request(chatId);
  if (reply?.type === 'chatStatsState') {
    const { type: _type, requestId: _requestId, ...usage } = reply;
    return usage;
  }
  throw new Error(reply?.type === 'chatStatsError' ? reply.message : 'The engine did not answer');
}
