/**
 * The Chats side panel (Figma 14 Chats panel 306:1433, and the left of 11 Shell 306:2201).
 *
 *   header      "Chats" + new chat
 *   search      filters every group by name; Ctrl K focuses it
 *   Active      chats that run, need you, or finished unread — DSH's activity rail ordering (store/activity.ts)
 *   projects    one folder per project, newest first; 5 chats, then "Show N more". A closed folder still lists its
 *               running and waiting chats
 *
 * Click opens the chat in the focused pane; Ctrl/⌘-click or middle-click opens it beside the others. Dragging a row
 * onto the workspace opens it at that snap zone, or moves it there when it is already open (shell/chatDrag.ts).
 *
 * Organic motion (motion.organic.*): a renamed chat backspaces and retypes its title, a chat that moves up in
 * Active lifts, travels and settles, and the counts roll like an odometer.
 */
import { createMemo, createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { ChatLoader, Icon, IconButton, Menu, tooltip, TreeFolder, TreeItem, type MenuEntry } from '../../components';
import { AnimatedList, Collapse } from '../../motion';
import { liftMoves, RetypeText, RollingNumber } from '../../motion/organic';
import { bridge, post } from '../../bridge';
import { readPersisted, writePersisted } from '../../persist';
import type { SidebarProject, SidebarSession } from '../../protocol';
import { isRunning, markRead, viewState } from '../../store';
import { activeChats, activityDetail, activityStatus, pendingInterrupt } from '../../store/activity';
import { focusedChatId, openChat, placeChat, type PlaceTarget } from '../../shell/layout';
import { makeChatDraggable } from '../../shell/chatDrag';
import { chatAction, actionLabel } from '../../components/loaders/actions';
import { openNextNewSession } from './Home';
import { chatTime, knownProjects, newSessionTarget, noFolderProject, parentFolder, projectGroups, projectName, selectProject, shortPath, type ProjectGroup } from './projects';
import { feature } from '../../store/features';
import './chats-panel.css';

/** How many chats each project folder shows before "Show N more" (feature chats.maxPerProject, at least 1). */
function visibleLimit(): number {
  const value = feature<number>('chats.maxPerProject');
  return Number.isFinite(value) && value > 0 ? value : 5;
}

const [closedFolders, setClosedFolders] = createSignal<string[]>(readPersisted<string[]>('closedFolders', []));
const [expandedFolders, setExpandedFolders] = createSignal<string[]>([]);

function setFolderOpen(key: string, open: boolean): void {
  const next = closedFolders().filter(item => item !== key);
  if (!open) next.push(key);
  setClosedFolders(next);
  writePersisted('closedFolders', next);
}

function toggleShowAll(key: string): void {
  const current = expandedFolders();
  setExpandedFolders(current.includes(key) ? current.filter(item => item !== key) : [...current, key]);
}

/** Opens a chat in the focused pane (or beside the others) and tells the engine which chat is active. */
export function openChatFromList(sessionId: string, beside: boolean): void {
  openChat(sessionId, { beside });
  markRead(sessionId);
  post({ type: 'selectSession', sessionId });
}

/** A row dragged onto the workspace: opens (or moves) the chat at that snap target, like openChatFromList. */
export function placeChatFromList(sessionId: string, target: PlaceTarget): void {
  if (!placeChat(sessionId, target)) return;
  markRead(sessionId);
  post({ type: 'selectSession', sessionId });
}

function onRowClick(event: MouseEvent, sessionId: string): void {
  openChatFromList(sessionId, event.ctrlKey || event.metaKey);
}

function onRowAuxClick(event: MouseEvent, sessionId: string): void {
  if (event.button === 1) openChatFromList(sessionId, true);
}

function ChatTip(props: { session: SidebarSession }): JSX.Element {
  const status = () => activityStatus(props.session.id);
  const action = () => chatAction(props.session.id);
  const command = () => {
    const interrupt = pendingInterrupt(props.session.id);
    if (interrupt?.kind === 'approval') return interrupt.detail;
    const timeline = viewState.timeline[props.session.id] || [];
    for (let index = timeline.length - 1; index >= 0; index -= 1) {
      const entry = timeline[index];
      if (entry.kind === 'tool' && entry.event.state === 'running') return [entry.event.title, entry.event.detail].filter(Boolean).join(' ');
    }
    return '';
  };
  const detail = () => {
    const current = status();
    if (current === 'running') {
      const run = viewState.runStates[props.session.id];
      return run?.label || (action() ? actionLabel[action()!] : 'Working');
    }
    return current ? activityDetail(props.session.id, current) : chatTime(props.session);
  };
  return (
    <div class="chat-tip">
      <div class="chat-tip-title">{props.session.name}</div>
      <div class="chat-tip-detail">{detail()}</div>
      <Show when={command()}>
        <div class="chat-tip-command type-mono">{command()}</div>
      </Show>
    </div>
  );
}

/** How long a first click on a row's delete button waits for the confirming second click. */
const deleteArmMs = 3000;

/**
 * Hover shows a delete button in place of the time; the first click arms it ("Delete?"), a second deletes.
 * Right-click opens a menu with "Delete chat" (no second step: the menu is the confirmation).
 */
function ChatRow(props: { session: SidebarSession; trailing: string; trailingWarn?: boolean; warn?: boolean }): JSX.Element {
  const [row, setRow] = createSignal<HTMLButtonElement>();
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [armed, setArmed] = createSignal(false);
  let disarmTimer = 0;
  onCleanup(() => window.clearTimeout(disarmTimer));

  const deleteChat = () => post({ type: 'deleteSession', sessionId: props.session.id });

  const onDeleteClick = (event: MouseEvent) => {
    event.stopPropagation();
    window.clearTimeout(disarmTimer);
    if (armed()) {
      setArmed(false);
      deleteChat();
      return;
    }
    setArmed(true);
    disarmTimer = window.setTimeout(() => setArmed(false), deleteArmMs);
  };

  return (
    <>
      <TreeItem
        ref={element => {
          setRow(element);
          makeChatDraggable(element, () => props.session.id);
          tooltip(element, () => <ChatTip session={props.session} />, { placement: 'right-start', delay: 600 });
        }}
        class={armed() ? 'chat-row delete-armed' : 'chat-row'}
        leading={<ChatLoader sessionId={props.session.id} size={12} />}
        label={<RetypeText value={props.session.name || 'New chat'} data-motion="chat-title" />}
        trailing={
          <>
            <span class="chat-row-time">{props.trailing}</span>
            <span
              class="chat-row-delete"
              role="button"
              tabIndex={-1}
              aria-label={armed() ? 'Confirm delete' : 'Delete chat'}
              onClick={onDeleteClick}
              onPointerDown={event => event.stopPropagation()}
            >
              <Show when={armed()} fallback={<Icon name="trash" size={12} />}>
                Delete?
              </Show>
            </span>
          </>
        }
        trailingTone={props.trailingWarn ? 'warn' : undefined}
        tone={props.warn ? 'warn' : undefined}
        selected={focusedChatId() === props.session.id}
        onClick={event => onRowClick(event, props.session.id)}
        onAuxClick={event => onRowAuxClick(event, props.session.id)}
        onContextMenu={event => {
          event.preventDefault();
          setMenuOpen(true);
        }}
        onPointerLeave={() => {
          window.clearTimeout(disarmTimer);
          setArmed(false);
        }}
      />
      <Menu
        anchor={row()}
        open={menuOpen()}
        onClose={() => setMenuOpen(false)}
        placement="bottom-end"
        items={[{ id: 'delete', label: 'Delete chat', danger: true }]}
        onSelect={() => {
          setMenuOpen(false);
          deleteChat();
        }}
      />
    </>
  );
}

/**
 * Right-click on a project folder offers "Delete category": after an "are you sure" it deletes every chat in that
 * folder (running chats are kept), so the folder leaves the tree.
 */
function useFolderMenu(group: () => ProjectGroup): {
  setRow: (element: HTMLButtonElement) => void;
  onContextMenu: (event: MouseEvent) => void;
  menu: () => JSX.Element;
} {
  const [row, setRow] = createSignal<HTMLButtonElement>();
  const [open, setOpen] = createSignal(false);

  const deleteCategory = () => {
    const current = group();
    const name = current.project ? current.project.name : 'No folder';
    const count = current.sessions.length;
    const running = current.sessions.filter(session => isRunning(session.id)).length;
    const keptNote = running ? `\n\n${running} running chat${running === 1 ? '' : 's'} will be kept.` : '';
    const message = `Delete "${name}" and its ${count} chat${count === 1 ? '' : 's'}? This cannot be undone.${keptNote}`;
    if (!window.confirm(message)) return;
    post({ type: 'deleteSessions', sessionIds: current.sessions.map(session => session.id) });
  };

  return {
    setRow,
    onContextMenu: event => {
      event.preventDefault();
      setOpen(true);
    },
    menu: () => (
      <Menu
        anchor={row()}
        open={open()}
        onClose={() => setOpen(false)}
        placement="bottom-end"
        items={[{ id: 'delete', label: 'Delete category', danger: true }]}
        onSelect={() => {
          setOpen(false);
          deleteCategory();
        }}
      />
    ),
  };
}

function rowTrailing(session: SidebarSession): { text: string; warn: boolean } {
  const interrupt = pendingInterrupt(session.id);
  if (interrupt) return { text: interrupt.kind === 'question' ? 'needs answer' : 'needs approval', warn: true };
  return { text: chatTime(session), warn: false };
}

/** How many recent project folders the new chat menu offers before "Choose folder…". */
const recentProjectLimit = 4;
const chooseFolderId = '__choose__';
const noFolderId = '__no_folder__';

/** Starts a chat in a folder (or none) and opens it in a pane. The choice also becomes Home's project. */
function startChatIn(project: SidebarProject): void {
  selectProject(project);
  openNextNewSession();
  post({ type: 'newSession', ...newSessionTarget(project) });
}

/** "+" in the header: the most recent project folders, then the system folder picker. */
function NewChatButton(): JSX.Element {
  const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
  const [open, setOpen] = createSignal(false);
  const recent = () => knownProjects().slice(0, recentProjectLimit);
  // Dev screenshots (tools/shot.mjs "shell2x2?open=newChat") open the menu without a click.
  onMount(() => {
    if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('open') === 'newChat') {
      window.setTimeout(() => setOpen(true), 300);
    }
  });

  // Dev screenshots (tools/shot.mjs "chatpane?open=newChat") open the menu without a click.
  onMount(() => {
    if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('open') === 'newChat') {
      window.setTimeout(() => setOpen(true), 300);
    }
  });

  const items = (): MenuEntry[] => [
    { kind: 'group', label: 'New chat in' },
    ...recent().map(project => ({
      id: project.path,
      label: project.name,
      hint: parentFolder(project.path),
      icon: 'folder' as const,
    })),
    ...(recent().length ? [{ kind: 'separator' as const }] : []),
    { id: noFolderId, label: 'No folder', icon: 'chats' },
    { id: chooseFolderId, label: 'Choose folder…', icon: 'plus' },
  ];

  const onSelect = async (id: string) => {
    setOpen(false);
    if (id === noFolderId) { startChatIn(noFolderProject); return; }
    if (id !== chooseFolderId) {
      const project = recent().find(item => item.path === id);
      if (project) startChatIn({ name: project.name, path: project.path });
      return;
    }
    const path = await bridge().pickFolder();
    if (path) startChatIn({ name: projectName(path), path });
  };

  return (
    <>
      <IconButton ref={setAnchor} icon="plus" label="New chat" active={open()} onClick={() => setOpen(!open())} />
      <Menu
        anchor={anchor()}
        open={open()}
        onClose={() => setOpen(false)}
        onSelect={id => void onSelect(id)}
        items={items()}
        placement="bottom-end"
        class="new-chat-menu"
      />
    </>
  );
}

export function ChatsPanel(): JSX.Element {
  const [query, setQuery] = createSignal('');
  let searchInput: HTMLInputElement | undefined;

  const matches = (session: SidebarSession) => {
    const text = query().trim().toLowerCase();
    return !text || (session.name || '').toLowerCase().includes(text);
  };

  const active = createMemo(() => activeChats().filter(item => matches(item.session)));
  const groups = createMemo(() =>
    projectGroups()
      .map(group => ({ ...group, sessions: group.sessions.filter(matches) }))
      .filter(group => group.sessions.length > 0 || !query()),
  );

  onMount(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchInput?.focus();
        searchInput?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    onCleanup(() => window.removeEventListener('keydown', onKey));
  });

  return (
    <aside class="side-panel chats-panel" aria-label="Chats">
      <header class="chats-header">
        <h2 class="type-heading">Chats</h2>
        <NewChatButton />
      </header>
      <label class="chats-search">
        <Icon name="search" size={14} />
        <input
          ref={searchInput}
          type="search"
          placeholder="Search chats"
          value={query()}
          onInput={event => setQuery(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              setQuery('');
              event.currentTarget.blur();
            }
          }}
        />
        <kbd class="type-caption">Ctrl K</kbd>
      </label>
      <div class="chats-tree">
        <Show when={active().length > 0}>
          <TreeFolder
            label="Active"
            trailing={<RollingNumber value={active().length} data-motion="chats-active-count" />}
            open={!closedFolders().includes('__active__')}
            onToggle={open => setFolderOpen('__active__', open)}
          >
            {/* Re-ranked chats lift, travel and settle (liftMoves on the AnimatedList's own container). */}
            <div
              style={{ display: 'contents' }}
              ref={element => {
                onMount(() => {
                  const container = element.firstElementChild;
                  if (container instanceof HTMLElement) liftMoves(container);
                });
              }}
            >
              <AnimatedList each={active()} key={item => item.session.id}>
                {item => (
                  <ChatRow
                    session={item().session}
                    trailing={item().session.project ? projectName(item().session.project!.path) : ''}
                    warn={item().status === 'blocked'}
                  />
                )}
              </AnimatedList>
            </div>
          </TreeFolder>
          <div class="chats-rule" />
        </Show>
        <AnimatedList each={groups()} key={group => group.key}>
          {group => {
            const showAll = () => expandedFolders().includes(group().key) || !!query();
            const visible = () => (showAll() ? group().sessions : group().sessions.slice(0, visibleLimit()));
            const hidden = () => group().sessions.length - visible().length;
            const showToggle = () => hidden() > 0 || (expandedFolders().includes(group().key) && group().sessions.length > visibleLimit());
            // Memoised so the label is only rebuilt when it switches between "Show N more" and "Show less".
            const hasHidden = createMemo(() => hidden() > 0);
            // The menu deletes the whole folder, not just the chats the search shows.
            const fullGroup = () => projectGroups().find(item => item.key === group().key) || group();
            const folderMenu = useFolderMenu(fullGroup);
            const open = () => !closedFolders().includes(group().key);
            const ongoing = createMemo(() =>
              group().sessions.filter(session => {
                const status = activityStatus(session.id);
                return status === 'running' || status === 'blocked';
              }),
            );
            // `peek`: closed, but showing its ongoing chats. With none, a closed folder keeps the rows it had, so
            // they leave with the folder's collapse instead of changing under it.
            const shown = createMemo<{ rows: SidebarSession[]; peek: boolean }>(previous => {
              if (open()) return { rows: visible(), peek: false };
              if (ongoing().length) return { rows: ongoing(), peek: true };
              return previous ?? { rows: visible(), peek: false };
            });
            return (
              <>
                <TreeFolder
                  icon="folder"
                  label={group().project ? group().project!.name : 'No folder'}
                  trailing={group().project ? shortPath(group().project!.path) : ''}
                  open={open()}
                  contentOpen={open() || ongoing().length > 0}
                  onToggle={open => setFolderOpen(group().key, open)}
                  rowRef={folderMenu.setRow}
                  onContextMenu={folderMenu.onContextMenu}
                >
                  <AnimatedList each={shown().rows} key={session => session.id}>
                    {session => {
                      const trailing = () => rowTrailing(session());
                      return (
                        <ChatRow
                          session={session()}
                          trailing={trailing().text}
                          trailingWarn={trailing().warn}
                          warn={trailing().warn}
                        />
                      );
                    }}
                  </AnimatedList>
                  <Collapse open={showToggle() && !shown().peek}>
                    <TreeItem
                      class="chats-more"
                      tone="muted"
                      label={
                        hasHidden() ? (
                          <>
                            Show <RollingNumber value={hidden()} /> more
                          </>
                        ) : (
                          'Show less'
                        )
                      }
                      onClick={() => toggleShowAll(group().key)}
                    />
                  </Collapse>
                </TreeFolder>
                {folderMenu.menu()}
              </>
            );
          }}
        </AnimatedList>
        <Show when={!viewState.sessions.length}>
          <p class="chats-empty type-caption">No chats yet. Start one from Home.</p>
        </Show>
      </div>
    </aside>
  );
}
