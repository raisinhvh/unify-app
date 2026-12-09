/**
 * The chat action sheet (C03): long-press a chat row, or ⋯ in a chat. Rename (C03c) and Delete (C03b, confirmed)
 * follow as their own sheets. "Open on PC" from the draft is left out: the companion may not move the desktop's
 * selection.
 */
import { createEffect, createSignal, Show, type JSX } from 'solid-js';
import { Button, Icon } from '../../renderer/components';
import { viewState } from '../../renderer/store';
import { shortPath } from '../../renderer/screens/chats/projects';
import { isOnline, sendPost } from '../bridge/connection';
import { actionChatId, closeChat, openChatId, setActionChatId } from '../nav';
import { Sheet } from './Sheet';

type Step = 'menu' | 'rename' | 'delete';

export function ChatActions(): JSX.Element {
  const [step, setStep] = createSignal<Step>('menu');
  /** Kept after the sheet closes so the exit animation still shows the chat's name. */
  const [chatId, setChatId] = createSignal<string>();
  const [name, setName] = createSignal('');
  createEffect(() => {
    const id = actionChatId();
    if (id) {
      setChatId(id);
      setStep('menu');
    }
  });
  const session = () => viewState.sessions.find(item => item.id === chatId());
  const close = () => setActionChatId(undefined);
  const open = (target: Step) => () => !!actionChatId() && step() === target;

  const startRename = () => {
    setName(session()?.name || '');
    setStep('rename');
  };
  const commitRename = () => {
    const value = name().trim();
    const id = chatId();
    if (id && value && value !== session()?.name) sendPost({ type: 'renameSession', sessionId: id, name: value });
    close();
  };
  const confirmDelete = () => {
    const id = chatId();
    if (id && sendPost({ type: 'deleteSession', sessionId: id }) && openChatId() === id) closeChat();
    close();
  };

  return (
    <>
      <Sheet open={open('menu')()} onClose={close} bare>
        <div class="action-sheet-head">
          <div class="action-sheet-title">{session()?.name || 'New chat'}</div>
          <div class="action-sheet-meta">
            <Icon name="folder" size={12} />
            <span>{session()?.project?.path ? shortPath(session()!.project!.path) : 'No folder'}</span>
            <Show when={session()?.modelName}>
              <span class="action-sheet-model">{session()!.modelName}</span>
            </Show>
          </div>
        </div>
        <div class="group-card">
          <button type="button" class="group-row" disabled={!isOnline()} onClick={startRename}>
            <Icon name="edit" size={16} />
            <span>Rename</span>
          </button>
          <button type="button" class="group-row danger" disabled={!isOnline()} onClick={() => setStep('delete')}>
            <Icon name="trash" size={16} />
            <span>Delete</span>
          </button>
        </div>
        <button type="button" class="group-card cancel-card" onClick={close}>
          Cancel
        </button>
      </Sheet>

      <Sheet open={open('rename')()} onClose={close} title="Rename chat">
        <form
          class="sheet-form"
          onSubmit={event => {
            event.preventDefault();
            commitRename();
          }}
        >
          <input
            class="text-field"
            value={name()}
            enterkeyhint="done"
            aria-label="Chat name"
            ref={element => requestAnimationFrame(() => element.select())}
            onInput={event => setName(event.currentTarget.value)}
          />
          <Button variant="primary" class="wide-button" type="submit" disabled={!name().trim() || !isOnline()}>
            Save
          </Button>
        </form>
      </Sheet>

      <Sheet open={open('delete')()} onClose={close} bare>
        <div class="confirm-body">
          <div class="confirm-title">Delete “{session()?.name || 'New chat'}”?</div>
          <div class="confirm-text">The chat and its history are removed from Unify on your PC. This cannot be undone.</div>
        </div>
        <button type="button" class="group-card cancel-card danger" onClick={confirmDelete}>
          Delete chat
        </button>
        <button type="button" class="group-card cancel-card" onClick={close}>
          Cancel
        </button>
      </Sheet>
    </>
  );
}
