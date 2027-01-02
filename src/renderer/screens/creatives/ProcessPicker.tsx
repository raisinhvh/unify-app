/**
 * The user's styles (processes in code), or none. An agent makes and changes them in a normal chat. A style with
 * something wrong in it is shown with the reason and cannot be chosen.
 */
import { createSignal, For, onMount, Show, type JSX } from 'solid-js';
import type { CreativeKind, CreativeProcess } from '@engine/creatives/types';
import { Button, IconButton } from '../../components';
import { startChatWithDraft } from '../chats/Home';
import { createGlide } from './glide';
import { coverSource, createImage } from './images';
import { creativesStore, refreshProcesses, removeProcess } from './state';

/** The style's cover, or the start of what it says while there is none. */
function Look(props: { style: CreativeProcess }): JSX.Element {
  const cover = createImage(() => coverSource(props.style));
  return (
    <Show
      when={cover()}
      fallback={(
        <span class="creative-process-words type-label" aria-hidden="true">
          <Show when={props.style.cover === undefined}>
            <span>{props.style.excerpt}</span>
          </Show>
        </span>
      )}
    >
      {url => <img class="creative-process-cover" src={url()} alt="" draggable={false} />}
    </Show>
  );
}

export function ProcessPicker(props: {
  /** Only styles for this are shown, and a new one is asked for it. */
  kind: CreativeKind;
  /** Empty for no style. */
  selected: string;
  onSelect: (id: string) => void;
}): JSX.Element {
  const cards = new Map<string, HTMLElement>();
  const [removing, setRemoving] = createSignal<string>();
  const styles = () => creativesStore.processes.filter(process => process.kind === props.kind);
  const broken = () => creativesStore.brokenProcesses.filter(process => !process.kind || process.kind === props.kind);
  const glide = createGlide(() => {
    styles().map(process => process.id);
    broken().map(process => process.id);
    return cards.get(props.selected);
  });

  const remove = async (id: string) => {
    await removeProcess(id);
    setRemoving(undefined);
  };

  onMount(() => void refreshProcesses());

  const tools = (id: string, chatLabel: string, draft: () => string): JSX.Element => (
    <div class="creative-process-tools">
      <Show
        when={removing() === id}
        fallback={(
          <>
            <IconButton icon="edit" label={chatLabel} size="small" onClick={() => startChatWithDraft(draft())} />
            <IconButton icon="trash" label="Remove" size="small" onClick={() => setRemoving(id)} />
          </>
        )}
      >
        <span class="type-label">Remove it?</span>
        <Button onClick={() => setRemoving(undefined)}>Keep</Button>
        <Button class="creative-danger" onClick={() => void remove(id)}>Remove</Button>
      </Show>
    </div>
  );

  return (
    <div class="creative-processes" role="radiogroup" aria-label="Style">
      <div ref={glide.ref} class="creative-choice-selected" aria-hidden="true" />
      <div ref={element => cards.set('', element)} class="creative-process-card">
        <button
          type="button"
          class="creative-process-choose"
          role="radio"
          aria-checked={props.selected === ''}
          onClick={() => props.onSelect('')}
        >
          <span class="creative-process-words empty type-body" aria-hidden="true">Only what you ask for</span>
          <span class="creative-process-name creative-strong type-body">No style</span>
          <span class="creative-process-about type-body">The AI goes by what you write below.</span>
        </button>
      </div>
      <For each={styles()}>
        {process => (
          <div ref={element => cards.set(process.id, element)} class="creative-process-card">
            <button
              type="button"
              class="creative-process-choose"
              role="radio"
              aria-checked={props.selected === process.id}
              onClick={() => props.onSelect(process.id)}
            >
              <Look style={process} />
              <span class="creative-process-name creative-strong type-body">{process.name}</span>
              <span class="creative-process-about type-body">{process.description}</span>
            </button>
            {tools(process.id, 'Change in a chat', () => `Change the ${process.kind} style "${process.name}" for Creatives: `)}
          </div>
        )}
      </For>
      <For each={broken()}>
        {process => (
          <div class="creative-process-card broken">
            <div class="creative-process-choose">
              <span class="creative-process-words empty type-body">Cannot be used yet</span>
              <span class="creative-process-name creative-strong type-body">{process.name}</span>
              <span class="creative-process-about type-body">{process.problem}</span>
            </div>
            {tools(process.id, 'Fix in a chat', () => `Fix the style for Creatives in the folder "${process.id}". Unify says: ${process.problem} `)}
          </div>
        )}
      </For>
      <div class="creative-process-card">
        <button
          type="button"
          class="creative-process-choose"
          onClick={() => startChatWithDraft(`Create a ${props.kind} style for Creatives: `)}
        >
          <span class="creative-process-words empty type-body" aria-hidden="true">Made in a chat</span>
          <span class="creative-process-name creative-strong type-body">New style</span>
          <span class="creative-process-about type-body">Say what you like, and an agent makes the style with pictures and notes.</span>
        </button>
      </div>
    </div>
  );
}
