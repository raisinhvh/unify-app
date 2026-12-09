/**
 * New chat (C04): pick a project folder (or none), optionally write the first message, Start chat.
 * The chat is created on the PC in the background (the desktop's selection does not move), then opens here.
 * The model is the PC's default; it can be changed from the chat's composer once it is open.
 */
import { createEffect, createSignal, For, type JSX } from 'solid-js';
import { Button, Icon } from '../../renderer/components';
import type { SidebarProject } from '../../renderer/protocol';
import { knownProjects, shortPath } from '../../renderer/screens/chats/projects';
import { createChat, isOnline, sendPost } from '../bridge/connection';
import { newChatOpen, openChat, setNewChatOpen } from '../nav';
import { Sheet } from './Sheet';

export function NewChatSheet(): JSX.Element {
  /** undefined: nothing picked yet (the most recent project); null: No folder. */
  const [picked, setPicked] = createSignal<SidebarProject | null>();
  const [prompt, setPrompt] = createSignal('');
  const projects = () => knownProjects().slice(0, 6);
  const selected = () => (picked() === undefined ? projects()[0] ?? null : picked());

  createEffect(() => {
    if (newChatOpen()) {
      setPicked(undefined);
      setPrompt('');
    }
  });

  const close = () => setNewChatOpen(false);
  const start = () => {
    const project = selected();
    const chatId = createChat(project ? { name: project.name, path: project.path } : undefined);
    if (!chatId) return;
    const text = prompt().trim();
    if (text) sendPost({ type: 'sendPrompt', prompt: text, images: [], chatId });
    close();
    openChat(chatId);
  };

  const ProjectRow = (rowProps: { project: SidebarProject | null }) => {
    const active = () => (rowProps.project ? selected()?.path === rowProps.project.path : selected() === null);
    return (
      <button type="button" class="group-row" classList={{ selected: active() }} onClick={() => setPicked(rowProps.project)}>
        <Icon name={rowProps.project ? 'folder' : 'chats'} size={16} />
        <span class="row-text">
          <span class="row-title">{rowProps.project?.name || 'No folder'}</span>
          <span class="row-subtitle">{rowProps.project ? shortPath(rowProps.project.path) : 'Chat without a project'}</span>
        </span>
        <Icon name="check" size={16} class="row-check" style={{ opacity: active() ? 1 : 0 }} />
      </button>
    );
  };

  return (
    <Sheet open={newChatOpen()} onClose={close} title="New chat">
      <div class="sheet-label">Project folder</div>
      <div class="group-card">
        <For each={projects()}>{project => <ProjectRow project={project} />}</For>
        <ProjectRow project={null} />
      </div>
      <div class="sheet-label">First message</div>
      <textarea
        class="text-field text-area"
        rows={3}
        placeholder="What should the agent do? (optional)"
        value={prompt()}
        onInput={event => setPrompt(event.currentTarget.value)}
      />
      <Button variant="primary" icon="arrowUp" class="wide-button" disabled={!isOnline()} onClick={start}>
        Start chat
      </Button>
    </Sheet>
  );
}
