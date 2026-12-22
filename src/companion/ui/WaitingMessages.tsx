/**
 * Messages written while the PC is off, as bubbles at the end of the chat's timeline. They can be edited or
 * cancelled until the PC has them. The timeline is the desktop's, so this mounts its own box inside the feed
 * (ordered last) and puts it back when the feed is rebuilt.
 */
import { createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { Button, Icon } from '../../renderer/components';
import { AnimatedList } from '../../renderer/motion';
import { viewState } from '../../renderer/store';
import { isOnline, showNotice, status } from '../bridge/connection';
import { boxStillWaiting } from '../bridge/mailbox';
import { fieldsOf, opChatId, type StoredOp } from '../bridge/offlineCore';
import { hasSavedChat } from '../bridge/offlineStore';
import { cancelOp, editOp, ops, recent } from '../bridge/outbox';

/** A message's text without the attachment names the engine appends. */
const bare = (text: string) => text.replace(/(?:^|\n\n)\[Files: [\s\S]*\]\s*$/, '').trim();

function WaitingBubble(props: { op: StoredOp; sent: boolean }): JSX.Element {
  const [editing, setEditing] = createSignal(false);
  const message = () => fieldsOf(props.op);
  const pictures = () => (message().images ?? []).filter(file => file.mimeType.startsWith('image/'));
  const files = () => (message().images ?? []).filter(file => !file.mimeType.startsWith('image/'));
  const actionable = () => !props.sent && !isOnline();
  let editor: HTMLTextAreaElement | undefined;

  /** False (and says so) when the relay shows the PC has already taken it. */
  const stillHere = async (): Promise<boolean> => {
    if (!props.op.exposed || await boxStillWaiting() !== false) return true;
    showNotice('Your PC already has that message');
    return false;
  };
  const save = async () => {
    const text = editor?.value.trim() ?? '';
    if ((text || message().images?.length) && text !== message().prompt && await stillHere()) editOp(props.op.id, text);
    setEditing(false);
  };
  const cancel = async () => {
    if (await stillHere()) cancelOp(props.op.id);
  };

  return (
    <div class="waiting-message">
      <div class="feed-entry bubble user" classList={{ editing: editing() }}>
        <Show
          when={!editing()}
          fallback={
            <div class="message-editor">
              <textarea
                ref={element => {
                  editor = element;
                  queueMicrotask(() => element.focus());
                }}
                aria-label="Edit message"
                value={message().prompt ?? ''}
              />
              <div class="message-edit-actions">
                <Button variant="text" onClick={() => setEditing(false)}>Back</Button>
                <Button variant="primary" onClick={() => void save()}>Save</Button>
              </div>
            </div>
          }
        >
          <Show when={pictures().length}>
            <div class="bubble-images">
              <For each={pictures()}>
                {picture => (
                  <span class="bubble-image">
                    <img src={`data:${picture.mimeType};base64,${picture.data}`} alt={picture.name} />
                  </span>
                )}
              </For>
            </div>
          </Show>
          <Show when={message().prompt}>
            <div class="message-content">{message().prompt}</div>
          </Show>
          <Show when={files().length}>
            <div class="bubble-files">
              <For each={files()}>
                {file => (
                  <span class="bubble-file">
                    <Icon name="file" size={12} />
                    <span class="bubble-file-name">{file.name}</span>
                  </span>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </div>
      <div class="waiting-meta">
        <span>{actionable() ? 'Waiting for your PC' : 'Sending'}</span>
        <Show when={actionable() && !editing()}>
          <button type="button" class="waiting-action" onClick={() => setEditing(true)}>Edit</button>
          <button type="button" class="waiting-action" onClick={() => void cancel()}>Cancel</button>
        </Show>
      </div>
    </div>
  );
}

export function WaitingMessages(props: { chatId: string; screen: () => HTMLElement }): JSX.Element {
  const host = document.createElement('div');
  host.className = 'waiting-host';

  onMount(() => {
    const screen = props.screen();
    const attach = () => {
      const feed = screen.querySelector('.timeline .feed');
      if (feed && host.parentElement !== feed) feed.appendChild(host);
    };
    attach();
    const observer = new MutationObserver(attach);
    observer.observe(screen, { childList: true, subtree: true });
    onCleanup(() => {
      observer.disconnect();
      host.remove();
    });
  });

  const waiting = createMemo(() => {
    const shown = new Set((viewState.timeline[props.chatId] ?? []).flatMap(item => (
      item.kind === 'message' && item.role === 'user' ? [bare(item.text)] : []
    )));
    const mine = (op: StoredOp) => op.message.type === 'sendPrompt' && opChatId(op) === props.chatId;
    const missing = (op: StoredOp) => !shown.has((fieldsOf(op).prompt ?? '').trim());
    return [
      ...recent().filter(op => mine(op) && missing(op)).map(op => ({ op, sent: true })),
      ...ops().filter(op => mine(op) && (!isOnline() || missing(op))).map(op => ({ op, sent: false })),
    ];
  });

  const notSaved = () => (
    status() === 'offline'
    && !hasSavedChat(props.chatId)
    && !viewState.timeline[props.chatId]?.length
    && !ops().some(op => op.message.type === 'newSession' && opChatId(op) === props.chatId)
  );

  return (
    <Portal mount={host}>
      <Show when={notSaved()}>
        <p class="waiting-note">This chat isn’t saved on your phone. Its history loads when your PC is back.</p>
      </Show>
      <AnimatedList each={waiting()} key={entry => entry.op.id} class="waiting-list">
        {entry => <WaitingBubble op={entry().op} sent={entry().sent} />}
      </AnimatedList>
    </Portal>
  );
}
