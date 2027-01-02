/**
 * Creatives on the phone: the list, with a creative or the New form pushed over it. The state is the desktop screen's
 * own (renderer/screens/creatives/state.ts); only the layout is made for a thumb.
 */
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, type JSX } from 'solid-js';
import type { Creative } from '@engine/creatives/types';
// Fills the picture that the canvas and the player draw.
import '../../../../renderer/screens/creatives/director';
import {
  creativesStore,
  notice,
  openCreatives,
  selectCreative,
  selectedCreative,
  setNotice,
} from '../../../../renderer/screens/creatives/state';
import { resetView } from '../../../../renderer/screens/creatives/view';
import { isOnline } from '../../../bridge/connection';
import { closeApp, openedApp, showAppChat, type OpenedApp } from '../../../nav';
import { PushPage } from '../../../ui/Sheet';
import type { PhoneAppProps } from '../registry';
import { CreativeActions } from './CreativeActions';
import { CreativeDetail } from './CreativeDetail';
import { CreativeListPage } from './CreativeListPage';
import { NewCreativePage } from './NewCreativePage';
import './creatives.css';

/** The form stays under the new creative until that has slid over it. */
const formLeaveDelay = 600;

export default function CreativesApp(props: PhoneAppProps): JSX.Element {
  const [openId, setOpenId] = createSignal<string>();
  /** Kept while the page slides away. */
  const [shownId, setShownId] = createSignal<string>();
  /** What was asked for and is not known yet. */
  const [wanted, setWanted] = createSignal<OpenedApp>();
  const [loading, setLoading] = createSignal(false);
  const [formOpen, setFormOpen] = createSignal(false);
  const [actionsFor, setActionsFor] = createSignal<string>();
  let formTimer: number | undefined;

  const find = (id: string | undefined) => creativesStore.creatives.find(creative => creative.id === id);

  const open = (id: string) => {
    setWanted(undefined);
    setNotice(undefined);
    if (id !== shownId()) resetView();
    selectCreative(id);
    setShownId(id);
    setOpenId(id);
  };
  const close = () => {
    setWanted(undefined);
    // Opened from its card in a chat: back is that chat, not the list.
    if (openId() && openId() === props.opened.itemId) {
      closeApp();
      return;
    }
    setOpenId(undefined);
  };
  const openForm = () => {
    window.clearTimeout(formTimer);
    setWanted(undefined);
    setNotice(undefined);
    setFormOpen(true);
  };
  const onStarted = () => {
    const creative = selectedCreative();
    if (!creative) return;
    open(creative.id);
    formTimer = window.setTimeout(() => setFormOpen(false), formLeaveDelay);
  };

  createEffect(on(() => props.opened, opened => {
    setActionsFor(undefined);
    setFormOpen(false);
    const asked = opened.chatId || opened.itemId ? opened : undefined;
    setWanted(asked);
    if (!asked) setOpenId(undefined);
  }));
  createEffect(() => {
    const asked = wanted();
    const creative = asked && creativesStore.creatives.find(item => (
      item.id === asked.itemId || item.chatId === asked.chatId
    ));
    if (creative) open(creative.id);
  });
  // Deleted here or on the PC.
  createEffect(() => {
    if (openId() && creativesStore.opened && !find(openId())) setOpenId(undefined);
    if (actionsFor() && creativesStore.opened && !find(actionsFor())) setActionsFor(undefined);
  });

  // closeApp() forgets the chat while this page is still sliding away, so the opened app counts too.
  createEffect(() => showAppChat(openedApp() ? find(openId())?.chatId : undefined));

  const refresh = () => {
    if (!isOnline()) return;
    // A failed load leaves a notice that offers to try again, and this is that.
    if (notice()?.action) setNotice(undefined);
    setLoading(true);
    void openCreatives().finally(() => setLoading(false));
  };
  // Also runs on mount.
  createEffect(on(isOnline, refresh));
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') refresh();
  };
  onMount(() => document.addEventListener('visibilitychange', onVisibilityChange));
  onCleanup(() => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.clearTimeout(formTimer);
    showAppChat(undefined);
  });

  /** The last known record, so a deleted creative still has its name while its page leaves. */
  const shown = createMemo<Creative | undefined>(previous => find(shownId()) ?? previous);

  return (
    <>
      <CreativeListPage
        loading={loading()}
        onOpen={open}
        onNew={openForm}
        onActions={setActionsFor}
        onRetry={refresh}
      />
      {/* A back swipe on a page in here must not also close the app, which listens further out. */}
      <div onPointerDown={event => event.stopPropagation()}>
        <PushPage open={formOpen()} onClose={() => setFormOpen(false)}>
          <NewCreativePage onClose={() => setFormOpen(false)} onStarted={onStarted} />
        </PushPage>
        <PushPage open={!!openId()} onClose={close}>
          <Show when={shownId()} keyed>
            <CreativeDetail creative={shown()!} onClose={close} onActions={() => setActionsFor(shownId())} />
          </Show>
        </PushPage>
      </div>
      <CreativeActions creativeId={actionsFor()} onClose={() => setActionsFor(undefined)} />
    </>
  );
}
