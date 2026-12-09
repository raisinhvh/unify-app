/**
 * The renderer's view of every chat's built-in browser (src/engine/browser/contract.ts): live BrowserState and the
 * latest preview frame per chat, fed by `window.unify.browser`. One subscription for the whole window, made the
 * first time a card asks; each chat's state is fetched once on first use.
 *
 * Watching is reference counted per chat, so two cards (the same chat in two panes) can each watch and stop
 * without turning the other's frames off.
 */
import { createRoot, createSignal, type Accessor, type Setter } from 'solid-js';
import type {
  BrowserRect,
  BrowserState,
  BrowserUserCommand,
  UnifyBrowserApi,
  UnifyVaultApi,
} from '@engine/browser/contract';
import { bridge } from '../../../bridge';

/** `window.unify.browser`, or undefined when this host has no browser (VS Code, an older preload). */
export function browserApi(): UnifyBrowserApi | undefined {
  try {
    return (bridge() as { browser?: UnifyBrowserApi }).browser;
  } catch {
    return undefined;
  }
}

interface ChatBrowser {
  state: Accessor<BrowserState | undefined>;
  setState: Setter<BrowserState | undefined>;
  frame: Accessor<string | undefined>;
  setFrame: Setter<string | undefined>;
  watchers: number;
}

const chats = new Map<string, ChatBrowser>();
let subscribed = false;

function subscribe(api: UnifyBrowserApi): void {
  if (subscribed) return;
  subscribed = true;
  api.onState(next => entry(next.chatId).setState(next));
  api.onFrame((chatId, dataUrl) => entry(chatId).setFrame(dataUrl));
}

function entry(chatId: string): ChatBrowser {
  let found = chats.get(chatId);
  if (found) return found;
  const [state, setState] = createRoot(() => createSignal<BrowserState | undefined>(undefined));
  const [frame, setFrame] = createRoot(() => createSignal<string | undefined>(undefined));
  found = { state, setState, frame, setFrame, watchers: 0 };
  chats.set(chatId, found);
  const api = browserApi();
  if (api) {
    subscribe(api);
    void api.state(chatId).then(initial => {
      // A pushed state that arrived meanwhile is newer than this answer.
      if (initial && !state()) setState(initial);
    }).catch(() => undefined);
  }
  return found;
}

/** Live state of a chat's browser (undefined until it first opens). Reactive. */
export function browserState(chatId: string): BrowserState | undefined {
  return entry(chatId).state();
}

/** Latest preview frame (JPEG data URL). Reactive. Kept after the browser closes, for the dimmed card. */
export function browserFrame(chatId: string): string | undefined {
  return entry(chatId).frame();
}

/** Starts (true) or stops (false) one watcher of a chat's frames. Pair every true with a false. */
export function watchBrowser(chatId: string, watching: boolean): void {
  const chat = entry(chatId);
  const before = chat.watchers;
  chat.watchers = Math.max(0, before + (watching ? 1 : -1));
  if ((before > 0) !== (chat.watchers > 0)) browserApi()?.watch(chatId, chat.watchers > 0);
}

/**
 * A request from outside the card (the composer's browser indicator) to expand a chat's browser over its pane.
 * The chat's Timeline mounts the live card if it is outside the mounted window; the card expands and clears it.
 */
const [openRequest, setOpenRequest] = createRoot(() => createSignal<{ chatId: string } | undefined>(undefined));

export function requestBrowserOpen(chatId: string): void {
  // A fresh object each time, so asking again for the same chat still notifies.
  setOpenRequest({ chatId });
}

/** The pending open request, if any. Reactive. */
export function browserOpenRequest(): { chatId: string } | undefined {
  return openRequest();
}

export function clearBrowserOpenRequest(): void {
  setOpenRequest(undefined);
}

export function setBrowserBounds(chatId: string, rect: BrowserRect | null): void {
  browserApi()?.setBounds(chatId, rect);
}

export function browserCommand(chatId: string, command: BrowserUserCommand): void {
  browserApi()?.command(chatId, command);
}

/**
 * `window.unify.vault` (saved logins, contract.ts), or undefined when this host has none (VS Code, an older
 * preload). Read defensively: the bridge type may not declare it yet.
 */
export function vaultApi(): UnifyVaultApi | undefined {
  try {
    return (bridge() as { vault?: UnifyVaultApi }).vault;
  } catch {
    return undefined;
  }
}

/** A rejected vault call as one readable line (main rejects with an Error whose message is meant for people). */
export function vaultErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  // Electron prefixes IPC rejections with "Error invoking remote method '<channel>': Error: ".
  const message = raw.replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '').trim();
  return message || 'Something went wrong. Try again.';
}

/** "github.com" from a URL ('' when it has none). */
export function hostOf(url: string | undefined): string {
  if (!url) return '';
  try {
    const host = new URL(url).host;
    return host.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * What the URL field navigates to: a URL as typed, a bare host gets https://, anything else (spaces, no dot)
 * becomes a web search.
 */
export function addressToUrl(typed: string): string | undefined {
  const text = typed.trim();
  if (!text) return undefined;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^:]+:\d+(\/|$)/.test(text)) return text;
  if (!/\s/.test(text) && (/^[^/]+\.[^/]+/.test(text) || /^localhost(:\d+)?(\/|$)/.test(text) || /^[^:]+:\d+(\/|$)/.test(text))) {
    return `${/^localhost|^127\.|^\d+\.\d+\.\d+\.\d+/.test(text) ? 'http' : 'https'}://${text}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`;
}
