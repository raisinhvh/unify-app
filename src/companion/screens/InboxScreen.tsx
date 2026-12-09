/**
 * Inbox tab (C09): everything waiting on you across chats, grouped by chat. Approvals and questions are the
 * desktop chat's own rows (Allow / Always allow / Deny, the question form), so they behave the same here.
 * Then chats whose run finished while you were away (unread), and prompts scheduled with /schedule, with Send now
 * and Cancel. While the PC is offline the waiting items stay listed but dimmed and cannot be answered.
 */
import { createMemo, For, Show, type JSX } from 'solid-js';
import { Button, Icon } from '../../renderer/components';
import type { SidebarSession } from '../../renderer/protocol';
import { scheduledPrompts, unread, viewState } from '../../renderer/store';
import { relativeAge } from '../../renderer/screens/chats/projects';
import { QuestionRow } from '../../renderer/screens/chats/QuestionRow';
import '../../renderer/screens/chats/timeline.css';
import { isOnline, sendPost } from '../bridge/connection';
import { openChat, pendingItems, setActionChatId, type PendingEntry } from '../nav';
import { ApprovalRow } from '../ui/ApprovalRow';
import { ConnectionBanner } from '../ui/ConnectionBanner';
import { rowPress } from '../ui/press';

const chatName = (chatId: string | undefined) => viewState.sessions.find(item => item.id === chatId)?.name || 'New chat';

function dueLabel(dueAt: number): string {
  const minutes = Math.round((dueAt - Date.now()) / 60000);
  if (minutes <= 0) return 'Due now';
  if (minutes < 60) return `In ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `In ${hours}h ${minutes % 60}m`;
  return new Date(dueAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

/** A chat whose turn ended while you were elsewhere. Tap opens it (and marks it read). */
function FinishedRow(props: { session: SidebarSession }): JSX.Element {
  return (
    <button
      type="button"
      class="chat-list-row unread"
      ref={element => rowPress(element, {
        onTap: () => openChat(props.session.id),
        onLongPress: () => setActionChatId(props.session.id),
      })}
    >
      <span class="row-leading">
        <Icon name="check" size={14} />
      </span>
      <span class="row-text">
        <span class="row-title">{props.session.name || 'New chat'}</span>
        <span class="row-subtitle">Finished while you were away</span>
      </span>
      <span class="row-trailing">
        <span class="row-time">{relativeAge(unread()[props.session.id] || props.session.updatedAt)}</span>
        <span class="unread-dot" aria-label="Unread" />
      </span>
    </button>
  );
}

export function InboxScreen(): JSX.Element {
  const byChat = createMemo(() => {
    const groups = new Map<string, PendingEntry[]>();
    for (const entry of pendingItems()) {
      const list = groups.get(entry.chatId) || [];
      list.push(entry);
      groups.set(entry.chatId, list);
    }
    return [...groups.entries()].map(([chatId, entries]) => ({ chatId, entries }));
  });
  // Unread chats that are idle and not waiting on you (those are listed above).
  const finished = createMemo(() => {
    const finishedAt = unread();
    const waitingChats = new Set(pendingItems().map(entry => entry.chatId));
    return viewState.sessions
      .filter(session => session.id in finishedAt)
      .filter(session => !waitingChats.has(session.id))
      .filter(session => (viewState.runStates[session.id]?.state || 'idle') === 'idle')
      .sort((left, right) => finishedAt[right.id] - finishedAt[left.id]);
  });

  return (
    <div class="screen inbox-screen">
      <header class="screen-header">
        <h1 class="screen-title">Inbox</h1>
      </header>
      <ConnectionBanner />

      <Show
        when={byChat().length > 0 || finished().length > 0 || scheduledPrompts().length > 0}
        fallback={
          <div class="empty-state">
            <Icon name="check" size={24} />
            <span>Nothing needs you right now.</span>
          </div>
        }
      >
        <For each={byChat()}>
          {group => (
            <section class="list-section inbox-group" classList={{ dimmed: !isOnline() }}>
              <button type="button" class="section-head section-link" onClick={() => openChat(group.chatId)}>
                <span>{chatName(group.chatId)}</span>
                <Icon name="chevronRight" size={12} />
              </button>
              <div class="inbox-items">
                <For each={group.entries}>
                  {entry => (
                    <Show
                      when={entry.item.kind === 'approval' && entry.item}
                      fallback={<QuestionRow chatId={group.chatId} item={entry.item as Extract<PendingEntry['item'], { kind: 'question' }>} />}
                    >
                      {approval => <ApprovalRow item={approval()} disabled={!isOnline()} />}
                    </Show>
                  )}
                </For>
              </div>
            </section>
          )}
        </For>

        <Show when={finished().length > 0}>
          <section class="list-section">
            <div class="section-head">
              <span>Finished</span>
              <span class="section-meta">{finished().length}</span>
            </div>
            <For each={finished()}>{session => <FinishedRow session={session} />}</For>
          </section>
        </Show>

        <Show when={scheduledPrompts().length > 0}>
          <section class="list-section">
            <div class="section-head">
              <span>Scheduled</span>
              <span class="section-meta">{scheduledPrompts().length}</span>
            </div>
            <div class="group-card">
              <For each={scheduledPrompts()}>
                {prompt => (
                  <div class="scheduled-row">
                    <div class="row-text">
                      <span class="row-title">{prompt.prompt}</span>
                      <span class="row-subtitle">
                        {dueLabel(prompt.dueAt)} in {chatName(prompt.chatId)}
                      </span>
                    </div>
                    <div class="scheduled-actions">
                      <Button variant="text" disabled={!isOnline()} onClick={() => sendPost({ type: 'cancelScheduledPrompt', id: prompt.id })}>
                        Cancel
                      </Button>
                      <Button variant="secondary" disabled={!isOnline()} onClick={() => sendPost({ type: 'sendScheduledPromptNow', id: prompt.id })}>
                        Send now
                      </Button>
                    </div>
                  </div>
                )}
              </For>
            </div>
          </section>
        </Show>
      </Show>
    </div>
  );
}
