/**
 * Companion navigation and the "needs you" model.
 *
 *   tab            Chats | Inbox | Usage | Settings (bottom tab bar)
 *   openChatId     the chat pushed over the tabs (subscribed on the PC while open)
 *   actionChatId   the chat whose action sheet is up (long-press a row, or ⋯ in the chat)
 *   pendingItems   every approval / question still waiting, across chats (they arrive for every chat)
 */
import { createMemo, createRoot, createSignal } from 'solid-js';
import type { SidebarTimelineItem } from '../renderer/protocol';
import { markRead, viewState } from '../renderer/store';
import { resubscribe, subscribe } from './bridge/connection';

export type Tab = 'chats' | 'inbox' | 'usage' | 'settings';

export const [tab, setTab] = createSignal<Tab>('chats');
const [openChatId, setOpenChatId] = createSignal<string>();
export { openChatId };
export const [actionChatId, setActionChatId] = createSignal<string>();
export const [newChatOpen, setNewChatOpen] = createSignal(false);

export function openChat(chatId: string): void {
  setOpenChatId(chatId);
  resubscribe(chatId);
  markRead(chatId);
}

export function closeChat(): void {
  setOpenChatId(undefined);
  subscribe(null);
}

export type PendingApproval = Extract<SidebarTimelineItem, { kind: 'approval' }>;
export type PendingQuestion = Extract<SidebarTimelineItem, { kind: 'question' }>;

export interface PendingEntry {
  chatId: string;
  item: PendingApproval | PendingQuestion;
}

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
