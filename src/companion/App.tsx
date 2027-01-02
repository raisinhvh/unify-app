/**
 * The companion shell.
 *
 *   unpaired / denied   PairingScreen (C01, C12c)
 *   paired              the tab screens (Chats, Inbox, Apps, Usage, Settings) over a bottom tab bar; an open chat is a
 *                       page pushed over them (ChatScreen), and so is an open app (AppScreen); action, new-chat and hint sheets float above all
 *
 * Boot: theme, render, connectStore (the renderer store listens to the bridge), then connect to the stored PC.
 * `#chat=<id>` (a notification tap) opens that chat; `?tab=` picks a tab (screenshots, deep links).
 * Coming back to the foreground or getting the network back reconnects at once instead of waiting out the backoff.
 */
import { createEffect, createMemo, createSignal, For, Show, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { Icon, TooltipHost, type IconName } from '../renderer/components';
import { ImageContextMenuHost } from '../renderer/components/media';
import { ShutdownOverlay } from '../renderer/components/ShutdownOverlay';
import { setAppReducedMotion } from '../renderer/motion';
import { appEnabled, apps } from '../renderer/screens/apps/registry';
import { setHeldTodoChanges } from '../renderer/screens/todo/state';
import { connectStore, setChatVisibilityCheck, viewState } from '../renderer/store';
import { installTheme } from '../renderer/theme';
import { connect, isOnline, notice, reconnectNow, reportVisibility, status } from './bridge/connection';
import { todoChangeOf } from './bridge/offlineCore';
import { ops, recent } from './bridge/outbox';
import {
  appChatId, appOfChat, closeApp, closeChat, openApp, openChat, openChatId, openedApp, pendingItems, setTab, tab,
  type OpenedApp, type Tab,
} from './nav';
import { consumeChatFragment, storedPair } from './pairing';
import { AppScreen, AppsScreen } from './screens/AppsScreen';
import { ChatScreen } from './screens/ChatScreen';
import { ChatsScreen } from './screens/ChatsScreen';
import { InboxScreen } from './screens/InboxScreen';
import { PairingScreen } from './screens/PairingScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { UsageScreen } from './screens/UsageScreen';
import { ChatActions } from './ui/ChatActions';
import { Glyph } from './ui/Glyph';
import { HomeScreenHint } from './ui/HomeScreenHint';
import { NewChatSheet } from './ui/NewChatSheet';
import { PushPage } from './ui/Sheet';
import './companion.css';

const tabs: { id: Tab; label: string; icon: IconName | 'inbox' }[] = [
  { id: 'chats', label: 'Chats', icon: 'chats' },
  { id: 'inbox', label: 'Inbox', icon: 'inbox' },
  { id: 'apps', label: 'Apps', icon: 'apps' },
  { id: 'usage', label: 'Usage', icon: 'usage' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];

function TabBar(): JSX.Element {
  const waiting = () => pendingItems().length;
  const shown = createMemo(() => tabs.filter(item => item.id !== 'apps' || tab() === 'apps' || apps.some(app => appEnabled(app.id))));
  return (
    <nav class="tab-bar" aria-label="Sections">
      <For each={shown()}>
        {item => (
          <button
            type="button"
            class="tab-button"
            classList={{ active: tab() === item.id }}
            aria-current={tab() === item.id ? 'page' : undefined}
            onClick={() => {
              if (tab() === item.id) document.querySelector('.tab-content')?.scrollTo({ top: 0, behavior: 'smooth' });
              setTab(item.id);
            }}
          >
            <span class="tab-icon">
              {item.icon === 'inbox' ? <Glyph name="inbox" size={20} /> : <Icon name={item.icon} size={20} />}
              <Show when={item.id === 'inbox' && waiting() > 0}>
                <span class="tab-badge">{waiting() > 99 ? '99+' : waiting()}</span>
              </Show>
            </span>
            <span class="tab-label">{item.label}</span>
          </button>
        )}
      </For>
    </nav>
  );
}

function Shell(): JSX.Element {
  // The chat stays rendered while its page slides away after Back.
  const [shownChat, setShownChat] = createSignal<string>();
  createEffect(() => {
    const id = openChatId();
    if (id) setShownChat(id);
  });
  // A chat deleted (here or on the PC) closes its page.
  createEffect(() => {
    const id = openChatId();
    if (id && viewState.sessions.length > 0 && !viewState.sessions.some(item => item.id === id)) closeChat();
  });

  // A notification can open a chat before its PC has said that it belongs to an app.
  createEffect(() => {
    const id = openChatId();
    const app = id && appOfChat(id);
    if (app) openApp(app, id);
  });
  const [shownApp, setShownApp] = createSignal<OpenedApp>();
  createEffect(() => {
    const app = openedApp();
    if (app) setShownApp(app);
  });
  const shownAppId = createMemo(() => shownApp()?.id);

  return (
    <div class="companion-shell">
      <main class="tab-content">
        <Show when={tab() === 'chats'}>
          <ChatsScreen />
        </Show>
        <Show when={tab() === 'inbox'}>
          <InboxScreen />
        </Show>
        <Show when={tab() === 'apps'}>
          <AppsScreen />
        </Show>
        <Show when={tab() === 'usage'}>
          <UsageScreen />
        </Show>
        <Show when={tab() === 'settings'}>
          <SettingsScreen />
        </Show>
      </main>
      <TabBar />
      <PushPage open={!!openedApp()} onClose={closeApp}>
        <Show when={shownAppId()} keyed>
          {id => <AppScreen id={id} opened={shownApp()!} />}
        </Show>
      </PushPage>
      <PushPage open={!!openChatId()} onClose={closeChat}>
        <Show when={shownChat()} keyed>
          {chatId => <ChatScreen chatId={chatId} />}
        </Show>
      </PushPage>
      <ChatActions />
      <NewChatSheet />
      <ShutdownOverlay />
    </div>
  );
}

function Companion(): JSX.Element {
  const paired = () => status() !== 'unpaired' && status() !== 'denied';
  createEffect(() => setAppReducedMotion(!!viewState.features.reduceMotion));
  // Waiting to-do changes stay applied over whatever boards are shown, until the PC's own include them.
  createEffect(() => setHeldTodoChanges([...recent(), ...ops()].flatMap(op => todoChangeOf(op) ?? []), !isOnline()));
  return (
    <>
      <Show when={paired()} fallback={<PairingScreen />}>
        <Shell />
      </Show>
      <HomeScreenHint />
      <Show when={notice()}>
        <div class="toast" role="status">
          {notice()}
        </div>
      </Show>
    </>
  );
}

/** Mounts the companion. Call after setBridge (main.tsx). */
export function startCompanion(root: HTMLElement): void {
  installTheme();
  const params = new URLSearchParams(window.location.search);
  const requestedTab = params.get('tab');
  if (requestedTab && tabs.some(item => item.id === requestedTab)) setTab(requestedTab as Tab);

  const disposeRender = render(
    () => (
      <>
        <Companion />
        <TooltipHost />
        <ImageContextMenuHost />
      </>
    ),
    root,
  );
  // A chat counts as seen only while its page is open and the app is in front.
  setChatVisibilityCheck(chatId => chatId === (openChatId() ?? appChatId()) && document.visibilityState === 'visible');
  const stopListening = connectStore();

  const pair = storedPair();
  if (pair) connect(pair);
  const openFromHash = () => {
    const chatId = consumeChatFragment();
    if (chatId) openChat(chatId);
  };
  openFromHash();

  // The desktop suppresses pushes for the open chat while the app is in front, so both directions are reported.
  const onVisibilityChange = () => {
    reportVisibility();
    if (document.visibilityState === 'visible') reconnectNow();
  };
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('online', reconnectNow);
  window.addEventListener('hashchange', openFromHash);
  // The service worker asks an open app to show a chat (notification tap while the app is running).
  const onWorkerMessage = (event: MessageEvent) => {
    const data = event.data as { type?: string; chatId?: string } | undefined;
    if (data?.type === 'openChat' && data.chatId) openChat(data.chatId);
  };
  navigator.serviceWorker?.addEventListener('message', onWorkerMessage);

  import.meta.hot?.dispose(() => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('online', reconnectNow);
    window.removeEventListener('hashchange', openFromHash);
    navigator.serviceWorker?.removeEventListener('message', onWorkerMessage);
    stopListening();
    disposeRender();
  });
}
