/**
 * Apps agents can use (docs/contracts/apps.md): the list of them, their cards in the chat, and the news an app has for
 * the agent that started work in it. What an app can do is its own file (creativesApp.ts).
 */
import type { Host as ExtensionHost } from '../extension';
import { appTool, callApp } from '../apps/tool';
import { appEntryId, type AgentApp, type AppCard } from '../apps/types';
import type { DelegateResult, DelegateToolInfo } from '../delegate/host';
import { hasUnifyNote, queueUnifyNote, takeUnifyNotes } from '../delegate/messaging';
import { getUnifyFeature } from '../unify/settings';
import { creativesApp } from './creativesApp';
import type { Chat } from './types';

/** The agent that asks, and where it runs. */
export interface AppCaller {
  host: ExtensionHost;
  chat: Chat;
}

const APPS: readonly AgentApp<AppCaller>[] = [creativesApp];

/** Apps are opt-in: the user enables each in the Apps screen (the feature `apps.<id>`). */
const appEnabled = ({ id }: { id: string }): boolean => getUnifyFeature(`apps.${id}` as 'apps.creatives');

/** The tool for the apps that are on. None while all are off, so nothing mentions them. */
export function appTools(): DelegateToolInfo[] {
  const enabled = APPS.filter(appEnabled);
  return enabled.length ? [appTool(enabled)] : [];
}

/** Progress can change many times a second; the chat shows it at most this often. */
const CARD_MS = 250;
const NEWS = 'app-news:';
const ASIDE = 'app-aside:';

interface ShownCard {
  /** The last one sent, as text. */
  sent?: string;
  state?: AppCard['state'];
  next?: AppCard;
  timer?: NodeJS.Timeout;
}

const shown = new WeakMap<ExtensionHost, Map<string, ShownCard>>();

export async function useApp(this: ExtensionHost, chat: Chat, args: Record<string, unknown>): Promise<DelegateResult> {
  if (chat.record.creative) return { text: 'The agent of an app cannot start work in another one.', isError: true };
  const app = APPS.find(item => item.id === args.app);
  if (app && !appEnabled(app)) return { text: `${app.name} is turned off. The user can enable it in Apps.`, isError: true };
  return callApp(APPS.filter(appEnabled), { host: this, chat }, args);
}

export function hasChat(this: ExtensionHost, chatId: string): boolean {
  return !this.deletedSessions.has(chatId) && this.sessions().some(item => item.id === chatId);
}

/** Puts an app's work in the chat, or updates it there. A new state shows at once, progress a little later. */
export function showAppCard(this: ExtensionHost, chatId: string, card: AppCard): void {
  let cards = shown.get(this);
  if (!cards) shown.set(this, cards = new Map());
  const key = `${chatId}:${appEntryId(card)}`;
  let entry = cards.get(key);
  if (!entry) cards.set(key, entry = {});
  const target = entry;
  target.next = card;
  const send = (): void => {
    clearTimeout(target.timer);
    target.timer = undefined;
    const text = JSON.stringify(target.next);
    if (!target.next || text === target.sent || !this.hasChat(chatId)) return;
    target.sent = text;
    target.state = target.next.state;
    this.sidebar.postMessage({ type: 'appEvent', sessionId: chatId, card: target.next });
  };
  if (card.state !== target.state) send();
  else target.timer ??= setTimeout(send, CARD_MS).unref();
}

/**
 * Tells a chat's agent how work it started went: with its next Unify tool result while it works, otherwise in a new turn.
 * An `aside` is worth knowing but not worth a turn, so it waits for the next one. `key` names the work.
 */
export function tellAppNews(this: ExtensionHost, chatId: string, key: string, text: string, aside = false): void {
  queueUnifyNote(chatId, `${aside ? ASIDE : NEWS}${key}`, text);
  const chat = this.chats.get(chatId);
  if (chat && !aside) this.wakeForApps(chat);
}

/** Starts a turn for an idle chat whose agent has not heard an app's news. Returns whether it did. */
export function wakeForApps(this: ExtensionHost, chat: Chat): boolean {
  const id = chat.record.id;
  if (!hasUnifyNote(id, NEWS)) return false;
  return this.wakeChat(chat, {
    what: 'news from an app',
    announce: true,
    waiting: () => `Work you started in an app has ended while you waited on background tasks (they keep running).\n\n${takeUnifyNotes(id).join('\n')}`,
    idle: 'Work you started in an app has ended (see the Unify notes above). Go on with the user\'s request if something is left to do. Otherwise tell the user in a sentence or two.',
  });
}
