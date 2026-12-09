import type { Host as ExtensionHost } from '../extension';
import { browserController, type BrowserState } from '../browser/contract';
import { parseBrowserArgs } from '../browser/tool';
import type { DelegateResult } from '../delegate/host';
import type { SidebarTimelineItem } from '../sidebar/view';
import type { Chat, ChildRun } from './types';

const turnCards = new Map<string, { turn: string; cardId: string }>();
const stateTimers = new Map<string, ReturnType<typeof setTimeout>>();

function publishCard(host: ExtensionHost, chatId: string, timeline: SidebarTimelineItem[]): void {
  if (host.deletedSessions.has(chatId)) return;
  host.sidebar.postMessage({ type: 'timelineState', sessionId: chatId, timeline, subagents: host.sidebar.subagents(chatId) });
}

/** Append one live card per chat turn, shared with subagents and persisted by the sidebar timeline callback. */
export async function runBrowser(this: ExtensionHost, chat: Chat, args: Record<string, unknown>, _child?: ChildRun): Promise<DelegateResult> {
  const parsed = parseBrowserArgs(args);
  if ('error' in parsed) return { text: parsed.error, isError: true };
  const controller = browserController();
  if (!controller) return { text: 'The built-in browser is unavailable outside the Electron app.', isError: true };
  const chatId = chat.record.id;
  const timeline = this.sidebar.timeline(chatId);
  const lastUser = [...timeline].reverse().find(item => item.kind === 'message' && item.role === 'user');
  const turn = lastUser?.id || `turn:${chat.record.id}:${chat.segment}`;
  const previous = turnCards.get(chatId);
  if (!previous || previous.turn !== turn || !timeline.some(item => item.id === previous.cardId)) {
    const startedAt = Date.now();
    const cardId = `browser:${startedAt}`;
    turnCards.set(chatId, { turn, cardId });
    const state = controller.state(chatId);
    publishCard(this, chatId, [...timeline, { id: cardId, kind: 'browser', chatId, startedAt, url: state?.url, title: state?.title }]);
  }
  try {
    const result = await controller.run(chatId, parsed.action, { screenshot: parsed.screenshot });
    return {
      text: [result.text, result.snapshot].filter(Boolean).join('\n\n'),
      isError: result.isError,
      ...(result.screenshot ? {
        content: [{ type: 'image' as const, data: result.screenshot, mimeType: 'image/jpeg' as const }],
      } : {}),
    };
  } catch (error) {
    return { text: `Browser ${parsed.action.type} failed: ${error instanceof Error ? error.message : String(error)}`, isError: true };
  }
}

/** Register once at host startup; debounce state bursts before persisting the newest card. */
export function watchBrowser(this: ExtensionHost): void {
  const controller = browserController();
  if (!controller) return;
  const unsubscribe = controller.onState((state: BrowserState) => {
    if (stateTimers.has(state.chatId)) return;
    const timer = setTimeout(() => {
      stateTimers.delete(state.chatId);
      const timeline = this.sidebar.timeline(state.chatId);
      const index = timeline.findLastIndex(item => item.kind === 'browser');
      if (index < 0 || this.deletedSessions.has(state.chatId)) return;
      const card = timeline[index];
      if (card.kind !== 'browser' || card.url === state.url && card.title === state.title) return;
      const updated = [...timeline];
      updated[index] = { ...card, url: state.url, title: state.title };
      publishCard(this, state.chatId, updated);
    }, 200);
    stateTimers.set(state.chatId, timer);
  });
  this.disposables.push({
    dispose: () => {
      unsubscribe();
      for (const timer of stateTimers.values()) clearTimeout(timer);
      stateTimers.clear();
    },
  });
}

export async function closeChatBrowser(this: ExtensionHost, chatId: string): Promise<void> {
  const timer = stateTimers.get(chatId);
  if (timer) clearTimeout(timer);
  stateTimers.delete(chatId);
  turnCards.delete(chatId);
  await browserController()?.close(chatId);
}
