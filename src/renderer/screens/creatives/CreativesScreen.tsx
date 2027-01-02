/**
 * Creatives: watch agents make thumbnails and videos, mark what is wrong, and keep several going at once.
 *
 *   list of creatives | the picture and its stages | the chat with the agent and its note box, or the layers
 *
 * For a video the timeline stands in the place of the stages.
 *
 * The layout follows the width of the screen itself, not of the window, because the chat panel can sit beside it:
 * 'medium' turns the list into a row on top, 'narrow' also moves the right column under the picture.
 */
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, type JSX } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { Button, IconButton } from '../../components';
import { Notice } from '../../components/Notice';
import { Arrive } from '../../motion';
import { navigate } from '../../router';
import { openPane } from '../../shell/layout';
import { closeApp } from '../apps/state';
import { CreativeList } from './CreativeList';
import { ExportButton } from './ExportButton';
import { createImage, liveSource } from './images';
import { LiveView } from './LiveView';
import { NewCreative } from './NewCreative';
import { NeedsYou, SidePanel, type SideTab } from './SidePanel';
import {
  creating,
  creativesStore,
  notice,
  openCreatives,
  selectedCreative,
  setCreating,
  setNotice,
} from './state';
import { resetView } from './view';
import './creatives.css';
import './editor.css';
import './layers.css';
import './scene-window.css';

const mediumBelow = 1060;
const narrowBelow = 760;

export function CreativesScreen(): JSX.Element {
  const [layout, setLayout] = createSignal<'wide' | 'medium' | 'narrow'>('wide');
  const [sideTab, setSideTab] = createSignal<SideTab>('chat');
  let noteInput: HTMLTextAreaElement | undefined;

  onMount(() => void openCreatives());

  const observe = (element: HTMLElement) => {
    const measure = () => {
      const width = element.clientWidth;
      if (width) setLayout(width < narrowBelow ? 'narrow' : width < mediumBelow ? 'medium' : 'wide');
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    onMount(measure);
    onCleanup(() => observer.disconnect());
  };

  const empty = () => creativesStore.opened && !creativesStore.creatives.length;
  const making = () => creating() || empty();
  /** Keeps the last one while its view is being taken down after a delete. */
  const shown = createMemo<Creative | undefined>(previous => selectedCreative() ?? previous);
  const frameUrl = createImage(() => {
    const creative = selectedCreative();
    return creative && liveSource(creative);
  });
  createEffect(on(() => selectedCreative()?.id, resetView));

  const openChat = () => {
    setSideTab('chat');
    // In the narrow layout the chat is below the picture.
    queueMicrotask(() => noteInput?.closest('.creatives-side')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  };
  const focusNote = () => {
    setSideTab('chat');
    queueMicrotask(() => noteInput?.focus());
  };
  const openInWorkspace = () => {
    openPane('creatives');
    navigate('chats');
  };

  return (
    <div ref={observe} class="creatives" data-layout={layout()}>
      <header class="creatives-header">
        <div class="creatives-header-title">
          <IconButton icon="chevronRight" label="All apps" class="creatives-back" onClick={closeApp} />
          <h1 class="type-title">{making() ? 'New creative' : 'Creatives'}</h1>
        </div>
        <div class="creatives-header-actions">
          <IconButton icon="layout" label="Open in workspace" onClick={openInWorkspace} />
          <Show
            when={!making()}
            fallback={(
              <Show when={!empty()}>
                <Button variant="secondary" onClick={() => setCreating(false)}>Cancel</Button>
              </Show>
            )}
          >
            <Show when={selectedCreative()?.project?.name}>
              {name => <span class="creatives-project type-body" title={selectedCreative()?.project?.path}>{name()}</span>}
            </Show>
            <Show when={selectedCreative()}>
              {creative => <ExportButton creative={creative()} />}
            </Show>
            <Show when={creativesStore.opened}>
              <Button variant="primary" onClick={() => setCreating(true)}>New creative</Button>
            </Show>
          </Show>
        </div>
      </header>
      <Notice notice={notice()} onDismiss={() => setNotice(undefined)} />
      <Show when={creativesStore.opened}>
        <Show when={!making()} fallback={<NewCreative />}>
          <Arrive class="creatives-work" fromY={4}>
            <CreativeList />
            <Show when={selectedCreative()?.id} keyed>
              <main class="creatives-main">
                <div class="creatives-stage">
                  <Show when={layout() === 'narrow'}>
                    <NeedsYou creative={shown()!} onOpenChat={openChat} />
                  </Show>
                  <LiveView creative={shown()!} onMarked={focusNote} />
                </div>
                <aside class="creatives-side">
                  <Show when={layout() !== 'narrow'}>
                    <NeedsYou creative={shown()!} chatOpen={sideTab() === 'chat'} onOpenChat={openChat} />
                  </Show>
                  <SidePanel
                    creative={shown()!}
                    frameUrl={frameUrl()}
                    tab={sideTab()}
                    onTab={setSideTab}
                    onMarked={focusNote}
                    noteRef={input => {
                      noteInput = input;
                    }}
                  />
                </aside>
              </main>
            </Show>
          </Arrive>
        </Show>
      </Show>
    </div>
  );
}

export default CreativesScreen;
