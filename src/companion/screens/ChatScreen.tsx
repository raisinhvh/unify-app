/**
 * One chat (C05 to C08), pushed over the tabs. The body is the desktop chat pane's own parts, so the phone shows
 * everything a desktop chat shows:
 *
 *   header     back · name over status (loader, state, folder) · ⋯ (the same action sheet as a long-press, C03)
 *   job        JobBar
 *   timeline   Timeline: markdown, tools, subagents, approvals and questions inline, streaming text
 *   status     what the agent is doing right now
 *   changes    files this chat edited (read-only: reviewing diffs stays on the PC)
 *   schedule   ScheduleBar
 *   composer   Composer with the slash menu, model / effort pickers, Stop next to Send while running; Send
 *              then opens the same Send now / Queue menu as the desktop.
 *              Attach opens the photo library or camera (`accept="image/*"`).
 */
import { createEffect, createSignal, For, onMount, Show, type JSX } from 'solid-js';
import { Icon, IconButton, Loader, actionLabel, actionLoader, chatAction } from '../../renderer/components';
import { Collapse } from '../../renderer/motion';
import { markRead, requestChatHistory, viewState } from '../../renderer/store';
import { shortPath } from '../../renderer/screens/chats/projects';
import { Composer } from '../../renderer/screens/chats/Composer';
import { JobBar } from '../../renderer/screens/chats/JobBar';
import { ScheduleBar } from '../../renderer/screens/chats/ScheduleBar';
import { Timeline } from '../../renderer/screens/chats/Timeline';
import '../../renderer/screens/chats/chat-pane.css';
import { endSavedLoad, isOnline, status } from '../bridge/connection';
import { opChatId } from '../bridge/offlineCore';
import { hasSavedChat } from '../bridge/offlineStore';
import { ops } from '../bridge/outbox';
import { closeChat, setActionChatId } from '../nav';
import { ConnectionBanner } from '../ui/ConnectionBanner';
import { WaitingMessages } from '../ui/WaitingMessages';

function StatusLine(props: { chatId: string }): JSX.Element {
  const run = () => viewState.runStates[props.chatId];
  const action = () => chatAction(props.chatId);
  const running = () => (run()?.state || 'idle') !== 'idle';
  return (
    <Collapse open={running()}>
      <div class="chat-status">
        <Loader id={action() ? actionLoader[action()!] : undefined} size={12} />
        <span class="chat-status-label">{action() ? actionLabel[action()!] : 'Working'}</span>
        <Show when={run()?.label}>
          <span class="chat-status-detail">{run()!.label}</span>
        </Show>
      </div>
    </Collapse>
  );
}

const fileName = (path: string) => path.split(/[\\/]/).pop() || path;

/** The chat's edited files. Keep / undo / review need the PC's editor, so the phone only lists them. */
function ChangedFiles(props: { chatId: string }): JSX.Element {
  const [expanded, setExpanded] = createSignal(false);
  const pending = () => (viewState.chatDiffs?.[props.chatId] ?? []).filter(diff => diff.state !== 'rejected');
  const additions = () => pending().reduce((sum, diff) => sum + (diff.additions || 0), 0);
  const deletions = () => pending().reduce((sum, diff) => sum + (diff.deletions || 0), 0);
  return (
    <Collapse open={pending().length > 0}>
      <div class="changes">
        <div class="changes-head">
          <button type="button" class="changes-toggle" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>
            <span class="changes-file">
              <span class="changes-name">
                {pending().length === 1 ? fileName(pending()[0].path) : `${pending().length} files changed`}
              </span>
              <span class="diff-add">+{additions()}</span>
              <span class="diff-del">−{deletions()}</span>
            </span>
            <Icon name="chevronRight" size={12} style={{ rotate: expanded() ? '90deg' : '0deg' }} class="changes-chevron" />
          </button>
        </div>
        <Collapse open={expanded()}>
          <div class="changes-list">
            <For each={pending()}>
              {diff => (
                <div class="changes-row">
                  <span class="changes-path" title={diff.summary}>{diff.path}</span>
                  <span class="diff-add">+{diff.additions || 0}</span>
                  <span class="diff-del">−{diff.deletions || 0}</span>
                </div>
              )}
            </For>
          </div>
        </Collapse>
      </div>
    </Collapse>
  );
}

export function ChatScreen(props: { chatId: string }): JSX.Element {
  const session = () => viewState.sessions.find(item => item.id === props.chatId);
  const running = () => (viewState.runStates[props.chatId]?.state || 'idle') !== 'idle';
  let element!: HTMLDivElement;

  requestChatHistory(props.chatId);
  // Reading the chat marks it read, including turns that finish while it is open.
  createEffect(() => {
    void viewState.runStates[props.chatId]?.state;
    markRead(props.chatId);
  });
  // With the PC off no history is on its way, so the saved copy is shown as complete.
  createEffect(() => {
    const waitingNew = ops().some(op => op.message.type === 'newSession' && opChatId(op) === props.chatId);
    if (status() === 'offline' || (status() !== 'online' && (waitingNew || hasSavedChat(props.chatId)))) endSavedLoad(props.chatId);
  });

  onMount(() => {
    // The desktop composer accepts any file; on the phone attach means photos (library or camera on iOS).
    const fileInput = element.querySelector<HTMLInputElement>('.composer-stack input[type="file"]');
    fileInput?.setAttribute('accept', 'image/*');
  });

  return (
    <div ref={element} class="chat-screen" classList={{ running: running(), readonly: !isOnline() }}>
      <header class="chat-header">
        <IconButton icon="chevron" label="Back" class="chat-back" onClick={closeChat} />
        <div class="chat-header-text">
          <h1 class="chat-title">{session()?.name || 'New chat'}</h1>
          <div class="chat-subtitle">
            <Show when={running()} fallback={<span>Idle</span>}>
              <Loader id="relay" size={10} />
              <span>Running</span>
            </Show>
            <span class="chat-subtitle-folder">{session()?.project?.path ? shortPath(session()!.project!.path) : 'No folder'}</span>
          </div>
        </div>
        <IconButton icon="more" label="Chat actions" onClick={() => setActionChatId(props.chatId)} />
      </header>
      <ConnectionBanner compact />
      <div class="chat-body chat-pane">
        <JobBar chatId={props.chatId} />
        <Timeline chatId={props.chatId} />
        <WaitingMessages chatId={props.chatId} screen={() => element} />
        <div class="chat-pane-bottom">
          <StatusLine chatId={props.chatId} />
          <ChangedFiles chatId={props.chatId} />
          <ScheduleBar chatId={props.chatId} />
          <Composer chatId={props.chatId} placeholder="Ask anything, @ to mention a file" />
        </div>
      </div>
    </div>
  );
}
