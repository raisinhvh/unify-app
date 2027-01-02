/**
 * The phone's `UnifyBridge`: the desktop renderer's store and chat components run unchanged on top of it.
 *
 *   transport   one WebSocket to the desktop bridge (src/main/companion/protocol.ts), or the `?mock` fake
 *   hello       sent on open; `welcome` replays its snapshot to the store in order, then live `host` envelopes follow
 *   posts       renderer posts pass only when the companion allows them; `loadChat` is dropped (opening a chat
 *               already sent `subscribe`, and the desktop answers every subscribe with its own loadChat);
 *               everything else ('ready', 'openChats', 'pageChanged', ...) is dropped silently
 *   visible     every `subscribe` carries whether the app is in front, re-sent on visibilitychange, so the
 *               desktop skips pushes for the chat you are already looking at
 *   media       `unify-media://<sha256>` strings in host messages become `${mediaBase}/<sha256>?token=<token>`
 *   keepalive   ping every 20s; no pong within 10s closes the socket and reconnects
 *   reconnect   backoff 1s, 2s, 4s, 8s, then every 15s; online after three failed tries shows as offline
 *   relay       before welcome, a failed tunnel tries the relay for a new URL, then reconnects immediately
 *   state       getState / setState live in localStorage
 *   offline     posts that may wait go to the outbox (and the relay mailbox) while not online, and are sent after the
 *               next welcome, before subscribe; the last known state and recent chats replay on a cold start
 *   apps        requests to an app (src/main/companion/appChannels.ts) pass with their request id and never wait for
 *               later: without a connection they are answered here with an error. `watchApp` says which app is shown
 *   browser     `browser` (UnifyBrowserApi, remote flavour): states are cached from `browserState`; watches and the
 *               expanded page's viewport are remembered and re-sent after every welcome; setBounds becomes a
 *               debounced `browserViewport`; `input` sends taps, scrolls and typing (see protocol.ts "Browser")
 */
import { createSignal } from 'solid-js';
import type {
  CompanionAllowedPost,
  CompanionClientEnvelope,
  CompanionServerEnvelope,
  PairPayload,
} from '../../main/companion/protocol';
import type {
  BrowserState,
  BrowserUserCommand,
  BrowserUserInput,
  BrowserViewport,
  UnifyBrowserApi,
} from '../../engine/browser/contract';
import { APP_CHANNELS, allowedRequest, channelOfMessage } from '../../main/companion/appChannels';
import type { UnifyBridge } from '../../renderer/bridge';
import type { SidebarHostMessage, SidebarWebviewMessage } from '../../renderer/protocol';
import { updateStoredUrl } from '../pairing';
import { lookupRelay } from '../relay';
import {
  applyWelcome, forgetEverything, outboxFrames, queuePost, recordGlobal, resetSession, restore, restoreMedia,
  scheduleMailbox, setEmitter, settleRunning, toRenderer, watchMedia,
} from './offline';
import { noteOnline, saveChat, startChatCopies, watchChat } from './offlineStore';
import { ackOps } from './outbox';
import { uuid } from './uuid';

/** Mirrors COMPANION_ALLOWED_POSTS (protocol.ts is type-only on the phone). */
const allowedPosts: Record<CompanionAllowedPost, true> = {
  sendPrompt: true,
  cancel: true,
  approvalResponse: true,
  questionResponse: true,
  tuningChange: true,
  tuningAction: true,
  todoTick: true,
  todoAdd: true,
  todoRemove: true,
  todoClearDone: true,
  todoReport: true,
  unqueue: true,
  editMessage: true,
  forkChat: true,
  refreshUsage: true,
  newSession: true,
  renameSession: true,
  deleteSession: true,
  cancelScheduledPrompt: true,
  sendScheduledPromptNow: true,
  stopBackgroundProcess: true,
  setApproval: true,
  selectModel: true,
  selectEffort: true,
  selectSpeed: true,
  setUnifyFeature: true,
  cancelShutdown: true,
};

/** The desktop accepts `setUnifyFeature` only for the one-shot shutdown switch (cache.ts allowedPost). */
function postAllowed(message: SidebarWebviewMessage): boolean {
  if (!Object.hasOwn(allowedPosts, message.type)) return false;
  if (message.type === 'setUnifyFeature') return message.id === 'power.shutdownWhenIdle' && typeof message.value === 'boolean';
  return true;
}

const protocolVersion = 1;
const stateKey = 'unify-companion:state';
const pingEvery = 20000;
const pongWithin = 10000;
const backoffSteps = [1000, 2000, 4000, 8000, 15000];
/** Failed attempts in a row before "Reconnecting" turns into "PC offline". */
const offlineAfter = 3;

export type ConnectionStatus = 'unpaired' | 'connecting' | 'online' | 'reconnecting' | 'offline' | 'denied';
export type DeniedReason = Extract<CompanionServerEnvelope, { type: 'denied' }>['reason'];

/** The shape of a WebSocket the connection needs; the mock transport implements the same. */
export interface CompanionTransport {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
}

export type TransportFactory = (url: string) => CompanionTransport;

const [status, setStatus] = createSignal<ConnectionStatus>('unpaired');
const [deniedReason, setDeniedReason] = createSignal<DeniedReason>();
const [hostInfo, setHostInfo] = createSignal<{ name: string; version: string }>();
const [vapidPublicKey, setVapidPublicKey] = createSignal<string>();
const [lastOnlineAt, setLastOnlineAt] = createSignal<number>();
const [notice, setNotice] = createSignal<string>();
/** The apps this PC can show here; undefined before the first welcome, empty on a Unify from before apps. */
const [hostApps, setHostApps] = createSignal<readonly string[]>();
export { status, deniedReason, hostInfo, vapidPublicKey, lastOnlineAt, notice, hostApps };

/** Whether the phone can act right now (send, approve, rename...). Offline screens stay readable. */
export const isOnline = (): boolean => status() === 'online';

let pair: PairPayload | undefined;
let transportFactory: TransportFactory = url => new WebSocket(url) as unknown as CompanionTransport;
let socket: CompanionTransport | undefined;
let mediaBase = '';
let failures = 0;
let generation = 0;
let relayLookupInFlight = false;
let lastRelayLookupAt = 0;
let welcomedPair = false;
let restoring = false;
let retryTimer: number | undefined;
let pingTimer: number | undefined;
let pongTimer: number | undefined;
let noticeTimer: number | undefined;
/** Chat whose full stream is wanted; re-sent after every reconnect. */
let subscribedChat: string | null = null;
/** The app on screen; re-sent after every reconnect. */
let watchedApp: string | null = null;
/** Requests to apps that are not answered yet: the type of their answer, by request id. */
const askedApps = new Map<string, string>();
const listeners = new Set<(message: SidebarHostMessage) => void>();

/** A short line at the bottom of the screen ("Not connected"). */
export function showNotice(text: string): void {
  setNotice(text);
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => setNotice(undefined), 2600);
}

function emit(message: SidebarHostMessage): void {
  const rewritten = rewriteMedia(message);
  for (const listener of [...listeners]) listener(rewritten);
}

const storedMediaPattern = /^unify-media:\/\/([0-9a-f]{64})(\?thumb=1)?/i;

/** Every `unify-media://` string, anywhere in the message, as a tunnel URL. Everything else is copied as is. */
function rewriteMedia<T>(value: T): T {
  if (typeof value === 'string') {
    if (!mediaBase || !pair) return value;
    const app = APP_CHANNELS.find(channel => channel.files && value.startsWith(channel.files.prefix));
    if (app) {
      const host = mediaBase.replace(/\/media\/?$/, '');
      return `${host}/apps/${encodeURIComponent(pair.t)}/${app.id}/${value.slice(app.files!.prefix.length)}` as T;
    }
    const match = storedMediaPattern.exec(value);
    if (!match) return value;
    const thumb = match[2] ? '&thumb=1' : '';
    return `${mediaBase.replace(/\/$/, '')}/${match[1].toLowerCase()}?token=${encodeURIComponent(pair.t)}${thumb}` as T;
  }
  if (Array.isArray(value)) return value.map(item => rewriteMedia(item)) as T;
  if (!value || typeof value !== 'object') return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) result[key] = rewriteMedia(item);
  return result as T;
}

/** Whether the phone is showing the app right now (not backgrounded or locked). */
function appVisible(): boolean {
  return document.visibilityState === 'visible';
}

function sendSubscribe(): boolean {
  return send({
    type: 'subscribe',
    chatId: subscribedChat,
    visible: appVisible(),
  });
}

function sendWatchedApp(): void {
  send({ type: 'watchApp', app: appVisible() ? watchedApp : null });
}

/** The app on screen (null: none). Its own messages arrive only while it is set. */
export function watchApp(app: string | null): void {
  if (watchedApp === app) return;
  watchedApp = app;
  sendWatchedApp();
}

function failRequest(type: string, requestId: string): void {
  emit({ type, requestId, ok: false, message: 'Not connected to your PC.' } as unknown as SidebarHostMessage);
}

/** Nobody will answer these any more. */
function failRequests(): void {
  const lost = [...askedApps];
  askedApps.clear();
  for (const [requestId, type] of lost) failRequest(type, requestId);
}

/** Sends a request to an app; false when the message is not one. */
function askApp(message: SidebarWebviewMessage): boolean {
  const channel = allowedRequest(message);
  if (!channel) return false;
  const requestId = (message as unknown as { requestId: string }).requestId;
  if (send({ type: 'post', message })) askedApps.set(requestId, channel.reply);
  // Later, so the one asking has finished setting itself up.
  else window.setTimeout(() => failRequest(channel.reply, requestId), 0);
  return true;
}

function send(envelope: CompanionClientEnvelope): boolean {
  if (!socket || socket.readyState !== 1 || status() !== 'online') return false;
  socket.send(JSON.stringify(envelope));
  return true;
}

function clearTimers(): void {
  window.clearTimeout(retryTimer);
  window.clearInterval(pingTimer);
  window.clearTimeout(pongTimer);
  retryTimer = undefined;
  pingTimer = undefined;
  pongTimer = undefined;
}

function deviceName(): string {
  const agent = navigator.userAgent;
  if (/iPhone/.test(agent)) return 'iPhone';
  if (/iPad/.test(agent)) return 'iPad';
  if (/Android/.test(agent)) return 'Android phone';
  return 'Browser';
}

function scheduleRetry(): void {
  window.clearTimeout(retryTimer);
  const delay = backoffSteps[Math.min(failures, backoffSteps.length - 1)];
  retryTimer = window.setTimeout(open, delay);
}

function tryRelay(): void {
  if (!pair?.r || relayLookupInFlight || Date.now() - lastRelayLookupAt < 5000) return;
  const currentGeneration = generation;
  const { r, t } = pair;
  relayLookupInFlight = true;
  lastRelayLookupAt = Date.now();
  void lookupRelay(r, t).then(url => {
    if (!url || generation !== currentGeneration || !pair || status() === 'online' || status() === 'denied' || url === pair.u) return;
    pair.u = url;
    try {
      updateStoredUrl(url);
    } catch {
      // Storage may be unavailable; use the fresh URL for this session regardless.
    }
    failures = 0;
    open();
  }).finally(() => {
    relayLookupInFlight = false;
  });
}

let timelinesWithoutRequests: () => SidebarHostMessage[] = () => [];

/**
 * Every welcome sends the open approvals and questions again. Without first dropping the ones on screen each reconnect
 * would show them twice, and one answered on the PC in the meantime would stay open. nav.ts gives the timelines, as
 * the connection cannot import the store.
 */
export function setRequestReset(timelines: () => SidebarHostMessage[]): void {
  timelinesWithoutRequests = timelines;
}

function handleEnvelope(envelope: CompanionServerEnvelope): void {
  switch (envelope.type) {
    case 'welcome':
      failures = 0;
      mediaBase = envelope.mediaBase;
      setHostInfo(envelope.host);
      setVapidPublicKey(envelope.vapidPublicKey);
      setHostApps(envelope.apps ?? []);
      setDeniedReason(undefined);
      setStatus('online');
      setLastOnlineAt(Date.now());
      welcomedPair = true;
      applyWelcome(envelope.snapshot, envelope.mediaBase);
      for (const message of timelinesWithoutRequests()) toRenderer(message);
      for (const message of envelope.snapshot) toRenderer(message);
      restoreMedia();
      // Waiting changes go first, so the subscribed chat's timeline already has them.
      for (const frame of outboxFrames()) send({ type: 'outbox', ops: frame });
      // Always sent (even with no chat open) so the desktop learns whether the app is in front.
      sendSubscribe();
      sendWatchedApp();
      resendBrowser();
      startChatCopies(chatIds => send({ type: 'offlineChats', chatIds }));
      scheduleMailbox();
      break;
    case 'outboxAck':
      ackOps(envelope.ids);
      break;
    case 'offlineChat':
      saveChat(envelope.chatId, envelope.messages);
      break;
    case 'browserState':
      browserStates.set(envelope.state.chatId, envelope.state);
      for (const listener of [...browserStateListeners]) listener(envelope.state);
      break;
    case 'browserFrame':
      for (const listener of [...browserFrameListeners]) listener(envelope.chatId, envelope.dataUrl);
      break;
    case 'browserFocus':
      for (const listener of [...browserFocusListeners]) listener(envelope.chatId, envelope.editable);
      break;
    case 'host':
      setLastOnlineAt(Date.now());
      noteOnline(Date.now());
      if (channelOfMessage(envelope.message.type)?.reply) {
        askedApps.delete((envelope.message as unknown as { requestId: string }).requestId);
      }
      recordGlobal(envelope.message);
      toRenderer(envelope.message);
      break;
    case 'pong':
      window.clearTimeout(pongTimer);
      pongTimer = undefined;
      setLastOnlineAt(Date.now());
      noteOnline(Date.now());
      break;
    case 'denied':
      setDeniedReason(envelope.reason);
      // A stale token or a phone replaced by another tab must not loop; timeouts and protocol hiccups retry.
      if (envelope.reason === 'bad-token' || envelope.reason === 'replaced' || envelope.reason === 'disabled') {
        setStatus('denied');
        stop();
      }
      break;
  }
}

function open(): void {
  if (!pair) return;
  clearTimers();
  if (socket) {
    socket.onclose = null;
    socket.close();
  }
  failRequests();
  setStatus(failures === 0 && !welcomedPair ? 'connecting' : failures >= offlineAfter ? 'offline' : 'reconnecting');
  let next: CompanionTransport;
  try {
    next = transportFactory(pair.u);
  } catch {
    failures += 1;
    scheduleRetry();
    tryRelay();
    return;
  }
  let welcomed = false;
  socket = next;
  next.onopen = () => {
    try {
      next.send(JSON.stringify({ type: 'hello', token: pair!.t, device: deviceName(), protocol: protocolVersion } satisfies CompanionClientEnvelope));
    } catch {
      next.close();
      return;
    }
    pingTimer = window.setInterval(() => {
      if (!send({ type: 'ping' })) return;
      window.clearTimeout(pongTimer);
      pongTimer = window.setTimeout(() => next.close(), pongWithin);
    }, pingEvery);
  };
  next.onmessage = event => {
    try {
      const envelope = JSON.parse(String(event.data)) as CompanionServerEnvelope;
      if (envelope.type === 'welcome') welcomed = true;
      handleEnvelope(envelope);
    } catch (error) {
      console.warn('[companion] bad frame', error);
    }
  };
  next.onerror = () => undefined;
  next.onclose = () => {
    if (socket !== next) return;
    socket = undefined;
    window.clearInterval(pingTimer);
    window.clearTimeout(pongTimer);
    failRequests();
    if (status() === 'denied') return;
    failures += 1;
    setStatus(failures >= offlineAfter ? 'offline' : 'reconnecting');
    if (status() === 'offline') settleRunning();
    scheduleRetry();
    if (!welcomed) tryRelay();
  };
}

function stop(): void {
  clearTimers();
  if (socket) {
    socket.onclose = null;
    socket.close();
    socket = undefined;
  }
  failRequests();
}

/** Starts (or restarts) the connection to the paired PC. */
export function connect(payload: PairPayload): void {
  generation += 1;
  const current = generation;
  stop();
  pair = payload;
  failures = 0;
  welcomedPair = false;
  restoring = true;
  setLastOnlineAt(undefined);
  setDeniedReason(undefined);
  setStatus('connecting');
  resetSession();
  void restore(payload, () => generation === current, (time, base) => {
    mediaBase = base;
    setLastOnlineAt(time);
  }, () => status() !== 'online')
    .catch(error => console.warn('[companion] could not restore the offline copy', error))
    .finally(() => {
      if (generation !== current) return;
      restoring = false;
      open();
    });
}

/** Try again now (Retry button, the app coming back to the foreground, the network returning). */
export function reconnectNow(): void {
  if (!pair || restoring) return;
  if (status() === 'online' && socket?.readyState === 1) return;
  if (status() === 'denied') {
    failures = 0;
    setDeniedReason(undefined);
  }
  open();
}

/** Drops the connection and the pairing state ("Forget this PC"). */
export function disconnect(): void {
  generation += 1;
  stop();
  pair = undefined;
  subscribedChat = null;
  restoring = false;
  setStatus('unpaired');
  setHostInfo(undefined);
  setHostApps(undefined);
  setLastOnlineAt(undefined);
  forgetEverything();
}

export function pairedHostName(): string | undefined {
  return hostInfo()?.name || pair?.n;
}

export function setTransportFactory(factory: TransportFactory): void {
  transportFactory = factory;
}

/** The chat the phone shows (null: list only). Re-sent on every reconnect. */
export function subscribe(chatId: string | null): void {
  if (subscribedChat === chatId) return;
  subscribedChat = chatId;
  if (chatId) watchChat(chatId);
  sendSubscribe();
}

/** Re-asks for the subscribed chat's timeline (e.g. reopening the same chat). */
export function resubscribe(chatId: string): void {
  subscribedChat = chatId;
  watchChat(chatId);
  sendSubscribe();
}

/** Tells the desktop the app went to the background or came back (document visibilitychange). */
export function reportVisibility(): void {
  sendSubscribe();
  sendWatchedApp();
}

/** Sends a push subscription (or null to stop pushes to this phone). */
export function sendPushSubscription(subscription: Extract<CompanionClientEnvelope, { type: 'push' }>['subscription']): boolean {
  return send({ type: 'push', subscription });
}

/** Sent now, or kept for later when it may wait. False (with a notice) when neither is possible. */
function deliver(message: SidebarWebviewMessage): boolean {
  if (send({ type: 'post', message })) return true;
  if (pair && status() !== 'denied' && queuePost(message)) return true;
  showNotice('Not connected to your PC');
  return false;
}

/** A post the phone makes itself (outside the renderer components). */
export function sendPost(message: SidebarWebviewMessage): boolean {
  return postAllowed(message) && deliver(message);
}

/** Starts a chat on the PC without moving the desktop's selection; resolves to its id. Works offline too. */
export function createChat(project: { name: string; path: string } | undefined): string | undefined {
  const id = uuid();
  const message: SidebarWebviewMessage = project
    ? { type: 'newSession', project, id, background: true }
    : { type: 'newSession', noFolder: true, id, background: true };
  return sendPost(message) ? id : undefined;
}

/* Built-in browser (src/engine/browser/contract.ts; protocol.ts "Browser") */

/** Waits this long after the last setBounds before telling the PC, so keyboard-driven resizes do not thrash. */
const viewportDebounceMs = 150;

const browserStates = new Map<string, BrowserState>();
const browserStateListeners = new Set<(state: BrowserState) => void>();
const browserFrameListeners = new Set<(chatId: string, dataUrl: string) => void>();
const browserFocusListeners = new Set<(chatId: string, editable: boolean) => void>();
/** Chats whose frames this phone wants; re-sent after every reconnect. */
const watchedBrowsers = new Set<string>();
/** The expanded page area per chat (only chats that have one); re-sent after every reconnect. */
const browserViewports = new Map<string, BrowserViewport>();
const viewportTimers = new Map<string, number>();

/** After a welcome the bridge has forgotten this phone's watches and viewport: tell it again. */
function resendBrowser(): void {
  for (const chatId of watchedBrowsers) {
    send({
      type: 'browserWatch',
      chatId,
      watching: true,
    });
  }
  for (const [chatId, viewport] of browserViewports) {
    send({
      type: 'browserViewport',
      chatId,
      viewport,
    });
  }
}

function sameViewport(first: BrowserViewport | undefined, second: BrowserViewport | null): boolean {
  if (!first || !second) return !first && !second;
  return first.width === second.width && first.height === second.height;
}

function setBrowserViewport(chatId: string, viewport: BrowserViewport | null): void {
  window.clearTimeout(viewportTimers.get(chatId));
  viewportTimers.delete(chatId);
  if (sameViewport(browserViewports.get(chatId), viewport)) return;
  if (viewport) browserViewports.set(chatId, viewport);
  else browserViewports.delete(chatId);
  // Offline: dropped quietly; the remembered viewport goes out again after the next welcome.
  send({
    type: 'browserViewport',
    chatId,
    viewport,
  });
}

const companionBrowser: UnifyBrowserApi = {
  async state(chatId) {
    return browserStates.get(chatId);
  },
  onState(listener) {
    browserStateListeners.add(listener);
    return () => browserStateListeners.delete(listener);
  },
  watch(chatId, watching) {
    if (watching) watchedBrowsers.add(chatId);
    else watchedBrowsers.delete(chatId);
    send({
      type: 'browserWatch',
      chatId,
      watching,
    });
  },
  onFrame(listener) {
    browserFrameListeners.add(listener);
    return () => browserFrameListeners.delete(listener);
  },
  setBounds(chatId, rect) {
    // On the phone the bounds mean "expanded and settled at this size": the PC emulates that viewport.
    const viewport: BrowserViewport | null = rect
      ? {
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        }
      : null;
    window.clearTimeout(viewportTimers.get(chatId));
    viewportTimers.set(chatId, window.setTimeout(() => setBrowserViewport(chatId, viewport), viewportDebounceMs));
  },
  command(chatId, command: BrowserUserCommand) {
    // The vault stays on the PC.
    if (command.type === 'fillLogin') return;
    if (!send({ type: 'browserCommand', chatId, command })) showNotice('Not connected to your PC');
  },
  input(chatId, input: BrowserUserInput) {
    if (!send({ type: 'browserInput', chatId, input })) showNotice('Not connected to your PC');
  },
  onFocus(listener) {
    browserFocusListeners.add(listener);
    return () => browserFocusListeners.delete(listener);
  },
};

function detectPlatform(): UnifyBridge['platform'] {
  const agent = navigator.userAgent;
  if (/Mac|iPhone|iPad|iPod/.test(agent)) return 'darwin';
  if (/Linux|Android/.test(agent)) return 'linux';
  return 'win32';
}

setEmitter(emit);
watchMedia(() => status() !== 'online');

/** A chat opened with the PC off has nothing more coming, so its history is as loaded as it will get. */
export function endSavedLoad(chatId: string): void {
  emit({ type: 'chatLoaded', sessionId: chatId });
}

export const companionBridge: UnifyBridge = {
  post(message) {
    if (message.type === 'loadChat') {
      // openChat already sent `subscribe`, and the desktop posts loadChat for every subscribe; asking again here
      // would load the chat twice.
      return;
    }
    if (askApp(message)) return;
    if (postAllowed(message)) deliver(message);
  },
  onMessage(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getState<T>() {
    try {
      const raw = localStorage.getItem(stateKey);
      return raw ? (JSON.parse(raw) as T) : undefined;
    } catch {
      return undefined;
    }
  },
  setState(value) {
    try {
      localStorage.setItem(stateKey, JSON.stringify(value));
    } catch {
      // Storage full or private mode: renderer-local state just does not persist.
    }
  },
  platform: detectPlatform(),
  window: {
    minimize: () => undefined,
    maximize: () => undefined,
    close: () => undefined,
    isMaximized: async () => false,
  },
  pickFolder: async () => undefined,
  browser: companionBrowser,
  openExternal: url => {
    window.open(url, '_blank', 'noopener');
  },
};
