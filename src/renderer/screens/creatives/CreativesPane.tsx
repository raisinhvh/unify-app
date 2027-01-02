/**
 * Creatives in a workspace pane. What the full screen shows side by side are tabs here, like the file editor's:
 *
 *   Library | Picture (or Video, with its timeline) | Layers (or Scene) | Chat | New creative, while one is being made
 *
 * The picture stays mounted behind the other tabs at its real size, so coming back to it is instant, a video plays on
 * and the editor's keys keep working in the list of layers.
 */
import { createEffect, createMemo, createSignal, For, on, onMount, Show, type JSX } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
import { Icon, IconButton } from '../../components';
import { Notice } from '../../components/Notice';
import { Arrive, pressable } from '../../motion';
import { readPersisted, writePersisted } from '../../persist';
import { CreativeList } from './CreativeList';
import { ExportButton } from './ExportButton';
import { createImage, liveSource } from './images';
import { LayerPanel } from './LayerPanel';
import { LiveView } from './LiveView';
import { NewCreative } from './NewCreative';
import { NoteComposer } from './NoteComposer';
import { NeedsYou, Now, Scene, sideWork, Talk, workName } from './SidePanel';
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
import '../files/files.css';
import './creatives.css';
import './editor.css';
import './layers.css';
import './scene-window.css';
import './creatives-pane.css';

type WorkTab = 'library' | 'picture' | 'work' | 'chat';
type Tab = WorkTab | 'new';

const workTabs: WorkTab[] = ['library', 'picture', 'work', 'chat'];

const tabKey = 'creatives.pane.tab';

/** A press on one of these in the library chooses a creative, so its picture comes up. */
const choosesCreative = '.creative-card-open, .creative-card-name, .creative-card-status';

export function CreativesPane(): JSX.Element {
  const [chosenTab, setChosenTab] = createSignal(readPersisted<WorkTab>(tabKey, 'picture'));
  // The steps, which are in the chat now, had this place before.
  if (!workTabs.includes(chosenTab())) setChosenTab('chat');
  let noteInput: HTMLTextAreaElement | undefined;

  onMount(() => void openCreatives());

  const empty = () => creativesStore.opened && !creativesStore.creatives.length;
  /** Keeps the last one while its view is being taken down after a delete. */
  const shown = createMemo<Creative | undefined>(previous => selectedCreative() ?? previous);
  const work = () => {
    const creative = selectedCreative();
    return creative && sideWork(creative);
  };
  const frameUrl = createImage(() => {
    const creative = selectedCreative();
    return creative && liveSource(creative);
  });
  createEffect(on(() => selectedCreative()?.id, resetView));

  const tab = (): Tab => {
    if (creating() || empty()) return 'new';
    return chosenTab() === 'work' && !work() ? 'picture' : chosenTab();
  };
  const tabs = (): { key: Tab; name: string }[] => {
    const making = creating() || empty() ? [{ key: 'new' as const, name: 'New creative' }] : [];
    if (empty()) return making;
    return [
      { key: 'library', name: 'Library' },
      { key: 'picture', name: selectedCreative()?.kind === 'video' ? 'Video' : 'Picture' },
      ...(work() ? [{ key: 'work' as const, name: workName(selectedCreative()!) }] : []),
      { key: 'chat', name: 'Chat' },
      ...making,
    ];
  };
  const names = createMemo(() => tabs().map(item => item.key), undefined, {
    equals: (before, after) => before.join() === after.join(),
  });

  const openTab = (key: Tab) => {
    if (key === 'new') return;
    setCreating(false);
    setChosenTab(key);
    writePersisted(tabKey, key);
  };
  // A new creative was started: watch it being made.
  createEffect(on(creating, (now, before) => {
    if (before && !now && selectedCreative()?.status === 'starting') openTab('picture');
  }, { defer: true }));

  // In a little pane the strip scrolls: the tab that was opened comes into view.
  let strip: HTMLDivElement | undefined;
  createEffect(on([tab, names], () => queueMicrotask(() => {
    strip?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  })));

  const focusNote = () => {
    openTab('picture');
    queueMicrotask(() => noteInput?.focus());
  };

  const moveInTabs = (event: KeyboardEvent & { currentTarget: HTMLElement }) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const order = names();
    const index = (order.indexOf(tab()) + step + order.length) % order.length;
    openTab(order[index]);
    event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[index]?.focus();
  };

  const tabButton = (key: Tab): JSX.Element => (
    <div
      ref={element => pressable(element, 0.97)}
      class="files-tab creatives-pane-tab"
      classList={{ active: tab() === key }}
      role="tab"
      tabindex={tab() === key ? 0 : -1}
      aria-selected={tab() === key}
      onClick={() => openTab(key)}
    >
      <span class="files-tab-name">{tabs().find(item => item.key === key)?.name}</span>
      <Show when={key === 'new' && !empty()}>
        <button
          type="button"
          class="files-tab-close"
          aria-label="Close New creative"
          onClick={event => {
            event.stopPropagation();
            setCreating(false);
          }}
        >
          <Icon name="close" size={12} />
        </button>
      </Show>
    </div>
  );

  return (
    <div class="creatives creatives-pane" data-layout={tab() === 'new' ? 'narrow' : 'pane'}>
      <Show when={creativesStore.opened}>
        <div class="files-tabs-row">
          <div ref={strip} class="files-tabs" role="tablist" aria-label="Creatives" onKeyDown={moveInTabs}>
            <For each={names()}>{tabButton}</For>
          </div>
          <Show when={tab() !== 'new'}>
            <div class="files-tabs-actions">
              <Show when={selectedCreative()}>
                {creative => <ExportButton creative={creative()} />}
              </Show>
              <IconButton icon="plus" label="New creative" size="small" onClick={() => setCreating(true)} />
            </div>
          </Show>
        </div>
      </Show>
      <Notice notice={notice()} onDismiss={() => setNotice(undefined)} />
      <Show when={creativesStore.opened}>
        <div class="creatives-pane-body">
          <Show when={selectedCreative()?.id} keyed>
            <div
              class="creatives-pane-page creatives-pane-picture"
              classList={{ away: tab() !== 'picture' }}
              inert={tab() !== 'picture'}
            >
              <div class="creatives-stage">
                <NeedsYou creative={shown()!} onOpenChat={() => openTab('chat')} />
                <LiveView creative={shown()!} onMarked={focusNote} />
                <Now creative={shown()!} />
                <NoteComposer
                  creative={shown()!}
                  frameUrl={frameUrl()}
                  ref={input => {
                    noteInput = input;
                  }}
                />
              </div>
            </div>
            <Show when={tab() === 'work' && work()} keyed>
              {kind => (
                <Arrive class="creatives-pane-page" fromY={4}>
                  <Show
                    when={kind === 'layers'}
                    fallback={(
                      <div class="creative-scene-facts">
                        <Scene creative={shown()!} frameUrl={frameUrl()} onMarked={focusNote} />
                      </div>
                    )}
                  >
                    <LayerPanel creative={shown()!} />
                  </Show>
                </Arrive>
              )}
            </Show>
            <Show when={tab() === 'chat'}>
              <Arrive class="creatives-pane-page" fromY={4}>
                <Talk creative={shown()!} frameUrl={frameUrl()} />
              </Arrive>
            </Show>
          </Show>
          <Show when={tab() === 'library'}>
            <Arrive
              class="creatives-pane-page"
              fromY={4}
              onClick={(event: MouseEvent) => {
                if ((event.target as Element).closest(choosesCreative)) openTab('picture');
              }}
            >
              <CreativeList />
            </Arrive>
          </Show>
          <Show when={tab() === 'new'}>
            <div class="creatives-pane-page">
              <NewCreative />
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}

export default CreativesPane;
