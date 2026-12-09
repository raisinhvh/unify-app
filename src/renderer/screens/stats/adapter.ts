/**
 * Stats data adapter: the only place the Stats screen talks to the engine (types in @engine/unify/requests/stats).
 *
 *   usageStats   → usageStatsState   (or usageStatsError)
 *
 * The engine caches the usage log and reads only appended bytes, so asking again is cheap; the screen asks on
 * mount, every 30 s while it is open, and from its refresh button.
 * In vite dev the mock bridge (dev/mockBridge.ts) answers the same message, so there is no local mock here.
 */
import { post } from '../../bridge';
import { onHostMessage } from '../../store';
import type { SidebarWebviewMessage } from '../../protocol';
import type { UsageStats, UsageStatsReply } from '@engine/unify/requests/stats';

const pending = new Map<string, (reply: UsageStatsReply) => void>();
let nextId = 0;

onHostMessage(raw => {
  const message = raw as unknown as UsageStatsReply;
  if (message.type !== 'usageStatsState' && message.type !== 'usageStatsError') return;
  if (!message.requestId || !pending.has(message.requestId)) return;
  pending.get(message.requestId)!(message);
  pending.delete(message.requestId);
});

function request(timeout = 8000): Promise<UsageStatsReply | undefined> {
  const requestId = `stats:${Date.now()}:${nextId++}`;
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
      type: 'usageStats',
      requestId,
    } as unknown as SidebarWebviewMessage);
  });
}

/** Asks the engine for the aggregated usage log. Throws with the engine's message, or when it does not answer. */
export async function fetchUsageStats(): Promise<UsageStats> {
  const reply = await request();
  if (reply?.type === 'usageStatsState') {
    const { type: _type, requestId: _requestId, ...stats } = reply;
    return stats;
  }
  throw new Error(reply?.type === 'usageStatsError' ? reply.message : 'The engine did not answer');
}
