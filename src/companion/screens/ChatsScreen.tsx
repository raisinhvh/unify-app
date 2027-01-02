/**
 * Chats tab (C02).
 *
 *   header      the paired PC's name and its connection state, + New
 *   search      filters chats by name
 *   Needs you   chats waiting on an approval or a question; read-only and dimmed while the PC is offline
 *   projects    chats grouped by folder (renderer projectGroups), newest first
 *
 * Tap opens a chat; long-press opens the action sheet (C03).
 */
import { createMemo, createSignal, For, Show, type JSX } from 'solid-js';
import { Button, ChatLoader, Icon } from '../../renderer/components';
import { Collapse, createSpring } from '../../renderer/motion';
import { RetypeText } from '../../renderer/motion/organic';
import type { SidebarSession } from '../../renderer/protocol';
import { unread, viewState } from '../../renderer/store';
import { chatTime, projectGroups, relativeAge, shortPath } from '../../renderer/screens/chats/projects';
import { isOnline } from '../bridge/connection';
import { opChatId } from '../bridge/offlineCore';
import { ops } from '../bridge/outbox';
import { openChat, pendingItems, pendingSummary, setActionChatId, setNewChatOpen, type PendingEntry } from '../nav';
import { rowPress } from '../ui/press';
import { ConnectionBanner } from '../ui/ConnectionBanner';
import { HostHeader } from '../ui/HostHeader';

/** The quiet second line of a chat row. */
function chatSubtitle(session: SidebarSession): string {
  if (ops().some(op => (op.message.type === 'newSession' || op.message.type === 'sendPrompt') && opChatId(op) === session.id)) {
    return 'Waiting for your PC';
  }
  const run = viewState.runStates[session.id];
  if (run && run.state !== 'idle') return run.label || 'Working';
  if (session.id in unread()) return 'Finished while you were away';
  return 'Idle';
}

function PendingRow(props: { entry: PendingEntry }): JSX.Element {
  const session = () => viewState.sessions.find(item => item.id === props.entry.chatId);
  return (
    <button
      type="button"
      class="pending-card"
      ref={element => rowPress(element, {
        onTap: () => openChat(props.entry.chatId),
        onLongPress: () => setActionChatId(props.entry.chatId),
      })}
    >
      <span class="pending-ring" aria-hidden="true" />
      <span class="row-text">
        <span class="row-title">{session()?.name || 'New chat'}</span>
        <span class="row-subtitle warn">{pendingSummary(props.entry)}</span>
      </span>
      <span class="row-time">{relativeAge(session()?.updatedAt)}</span>
    </button>
  );
}

function ChatRow(props: { session: SidebarSession }): JSX.Element {
  const isUnread = () => props.session.id in unread();
  return (
    <button
      type="button"
      class="chat-list-row"
      classList={{ unread: isUnread() }}
      ref={element => rowPress(element, {
        onTap: () => openChat(props.session.id),
        onLongPress: () => setActionChatId(props.session.id),
      })}
    >
      <span class="row-leading">
        <ChatLoader sessionId={props.session.id} size={14} />
      </span>
      <span class="row-text">
        <span class="row-title">
          <RetypeText value={props.session.name || 'New chat'} data-motion="chat-title" />
        </span>
        <span class="row-subtitle">{chatSubtitle(props.session)}</span>
      </span>
      <span class="row-trailing">
        <span class="row-time">{chatTime(props.session)}</span>
        <Show when={isUnread()}>
          <span class="unread-dot" aria-label="Unread" />
        </Show>
      </span>
    </button>
  );
}

const openFoldersKey = 'unify-companion:open-folders';
const noFolderKey = '\u0000no-folder';

function readOpenFolders(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(openFoldersKey) || '[]');
    return Array.isArray(stored) ? stored.filter(item => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/** Folders start collapsed; the ones the user opens are remembered on this phone. */
const [openFolders, setOpenFolders] = createSignal<ReadonlySet<string>>(new Set(readOpenFolders()));

function toggleFolder(folderKey: string): void {
  const next = new Set(openFolders());
  if (next.has(folderKey)) {
    next.delete(folderKey);
  } else {
    next.add(folderKey);
  }
  setOpenFolders(next);
  localStorage.setItem(openFoldersKey, JSON.stringify([...next]));
}

function FolderSection(props: {
  folderKey: string;
  name: string;
  path?: string;
  sessions: SidebarSession[];
  forceOpen: boolean;
}): JSX.Element {
  const open = () => props.forceOpen || openFolders().has(props.folderKey);
  const chevronTurn = createSpring(() => (open() ? 90 : 0), 'indicator', { precision: 100 });
  return (
    <section class="list-section folder-section" classList={{ open: open() }}>
      <button
        type="button"
        class="section-head folder-toggle"
        aria-expanded={open()}
        onClick={() => toggleFolder(props.folderKey)}
      >
        <span class="section-name">
          <Icon
            name="chevronRight"
            size={12}
            class="folder-chevron"
            style={{ rotate: `${chevronTurn()}deg` }}
          />
          <Icon name="folder" size={13} />
          {props.name}
        </span>
        <span class="folder-meta">
          <Show when={props.path}>
            <span class="section-meta">{shortPath(props.path!)}</span>
          </Show>
          <span class="folder-count">{props.sessions.length}</span>
        </span>
      </button>
      <Collapse open={open()}>
        <div class="folder-rows">
          <For each={props.sessions}>{session => <ChatRow session={session} />}</For>
        </div>
      </Collapse>
    </section>
  );
}

export function ChatsScreen(): JSX.Element {
  const [query, setQuery] = createSignal('');
  const matches = (session: SidebarSession) => {
    const text = query().trim().toLowerCase();
    return !text || (session.name || 'New chat').toLowerCase().includes(text);
  };
  const groups = createMemo(() =>
    projectGroups()
      .map(group => ({ ...group, sessions: group.sessions.filter(matches) }))
      .filter(group => group.sessions.length > 0),
  );
  const waiting = createMemo(() => {
    const seen = new Set<string>();
    return pendingItems().filter(entry => {
      if (seen.has(entry.chatId)) return false;
      seen.add(entry.chatId);
      const session = viewState.sessions.find(item => item.id === entry.chatId);
      return !!session && matches(session);
    });
  });

  return (
    <div class="screen chats-screen">
      <HostHeader
        action={
          <Button variant="primary" icon="plus" class="new-chat-button" onClick={() => setNewChatOpen(true)}>
            New
          </Button>
        }
      />
      <ConnectionBanner />
      <label class="search-field">
        <Icon name="search" size={16} />
        <input
          type="search"
          placeholder="Search chats"
          enterkeyhint="search"
          value={query()}
          onInput={event => setQuery(event.currentTarget.value)}
        />
      </label>

      <Show when={waiting().length > 0}>
        <section class="list-section needs-you" classList={{ dimmed: !isOnline() }}>
          <div class="section-head">
            <span>Needs you</span>
            <span class="section-meta">{waiting().length} waiting</span>
          </div>
          <For each={waiting()}>{entry => <PendingRow entry={entry} />}</For>
        </section>
      </Show>

      <For each={groups()}>
        {group => (
          <FolderSection
            folderKey={group.project?.path ?? noFolderKey}
            name={group.project?.name || 'No folder'}
            path={group.project?.path}
            sessions={group.sessions}
            forceOpen={query().trim().length > 0}
          />
        )}
      </For>

      <Show when={viewState.sessions.some(session => !session.creative) && groups().length === 0}>
        <div class="empty-state">No chats match “{query()}”.</div>
      </Show>
      <Show when={viewState.sessions.every(session => session.creative)}>
        <div class="empty-state">
          <Icon name="chats" size={24} />
          <span>No chats yet. Start one with New.</span>
        </div>
      </Show>
    </div>
  );
}
