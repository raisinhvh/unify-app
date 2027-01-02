/**
 * Companion navigation and the "needs you" model.
 *
 *   tab            Chats | Inbox | Apps | Usage | Settings (bottom tab bar; Apps only while one is turned on)
 *   openChatId     the chat pushed over the tabs (subscribed on the PC while open)
 *   openedApp      the app pushed over the tabs, and the chat of the item it was opened for. A creative has a chat too,
 *                  but it is shown in its app: openChat and the shell (App.tsx) send it there
 *   appChatId      the chat the open app shows, for it to stay live and not send notifications
 *   actionChatId   the chat whose action sheet is up (long-press a row, or ⋯ in the chat)
 *   pendingItems   every approval / question still waiting, across chats (they arrive for every chat)
 */
import { createMemo, createRoot, createSignal } from 'solid-js';
import { unwrap } from 'solid-js/store';
import type { SidebarHostMessage, SidebarTimelineItem } from '../renderer/protocol';
import { markRead, viewState } from '../renderer/store';
import { appEnabled } from '../renderer/screens/apps/registry';
import { setAppHost } from '../renderer/screens/apps/state';
import { hostApps, resubscribe, setRequestReset, subscribe, watchApp } from './bridge/connection';
import { phoneApps } from './screens/apps/registry';

export type Tab = 'chats' | 'inbox' | 'apps' | 'usage' | 'settings';

export const [tab, setTab] = createSignal<Tab>('chats');
const [openChatId, setOpenChatId] = createSignal<string>();
export { openChatId };
export const [actionChatId, setActionChatId] = createSignal<string>();
export const [newChatOpen, setNewChatOpen] = createSignal(false);

export interface OpenedApp {
  id: string;
  /** Show the item this chat belongs to. A new object for every request, so asking again shows it again. */
  chatId?: string;
  /** Show this item (AppCard.id). Set when a card in a chat was tapped; going back from the item returns to that chat. */
  itemId?: string;
}

const [openedApp, setOpenedApp] = createSignal<OpenedApp>();
const [appChatId, setAppChatId] = createSignal<string>();
export { openedApp, appChatId };

/** The chat whose card opened the app. */
let cameFromChat: string | undefined;

export function openApp(id: string, chatId?: string): void {
  showApp({ id, chatId });
}

function showApp(opened: OpenedApp): void {
  cameFromChat = opened.itemId ? openChatId() : undefined;
  setOpenChatId(undefined);
  setOpenedApp(opened);
  watchApp(opened.id);
}

export function closeApp(): void {
  const chatId = cameFromChat;
  cameFromChat = undefined;
  setOpenedApp(undefined);
  watchApp(null);
  showAppChat(undefined);
  if (chatId) openChat(chatId);
}

setAppHost({
  reachable: () => !!hostApps()?.length,
  canOpen: appId => !!phoneApps[appId] && !!hostApps()?.includes(appId),
  open: (appId, itemId) => showApp({ id: appId, itemId }),
});

/** Called by the open app: which chat is on its screen right now, if any. */
export function showAppChat(chatId: string | undefined): void {
  if (appChatId() === chatId) return;
  setAppChatId(chatId);
  if (openChatId()) return;
  if (!chatId) {
    subscribe(null);
    return;
  }
  resubscribe(chatId);
  markRead(chatId);
}

/** The app that shows this chat instead of the chat page. */
export function appOfChat(chatId: string): string | undefined {
  const creative = viewState.sessions.some(session => session.id === chatId && session.creative);
  return creative && appEnabled('creatives') ? 'creatives' : undefined;
}

export function openChat(chatId: string): void {
  const app = appOfChat(chatId);
  if (app) {
    openApp(app, chatId);
    return;
  }
  setOpenChatId(chatId);
  resubscribe(chatId);
  markRead(chatId);
}

export function closeChat(): void {
  setOpenChatId(undefined);
  subscribe(appChatId() ?? null);
}

export type PendingApproval = Extract<SidebarTimelineItem, { kind: 'approval' }>;
export type PendingQuestion = Extract<SidebarTimelineItem, { kind: 'question' }>;

export interface PendingEntry {
  chatId: string;
  item: PendingApproval | PendingQuestion;
}

function isOpenRequest(item: SidebarTimelineItem): boolean {
  return (item.kind === 'approval' || item.kind === 'question') && item.status === 'pending';
}

setRequestReset(() => {
  const messages: SidebarHostMessage[] = [];
  for (const [sessionId, timeline] of Object.entries(unwrap(viewState.timeline))) {
    if (!timeline?.some(isOpenRequest)) continue;
    messages.push({
      type: 'timelineState',
      sessionId,
      timeline: timeline.filter(item => !isOpenRequest(item)),
      subagents: unwrap(viewState.subagents)[sessionId] ?? {},
      reset: true,
    });
  }
  return messages;
});

/** Waiting approvals and questions, newest chat first. */
export const pendingItems = createRoot(() =>
  createMemo<PendingEntry[]>(() => {
    const entries: PendingEntry[] = [];
    for (const session of viewState.sessions) {
      for (const item of viewState.timeline[session.id] || []) {
        if ((item.kind === 'approval' || item.kind === 'question') && item.status === 'pending') {
          entries.push({ chatId: session.id, item });
        }
      }
    }
    return entries;
  }),
);

/** The first thing a chat is waiting on, if any. */
export function pendingFor(chatId: string): PendingEntry | undefined {
  return pendingItems().find(entry => entry.chatId === chatId);
}

/** One line describing what a pending item asks. */
export function pendingSummary(entry: PendingEntry): string {
  if (entry.item.kind === 'approval') return `Approval: ${entry.item.detail || entry.item.title}`;
  return `Question: ${entry.item.questions[0]?.question || 'The agent has a question'}`;
}
