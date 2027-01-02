/**
 * DEV ONLY (`?mock`). A fake desktop bridge behind the WebSocket interface, fed from the renderer's fixtures
 * (src/renderer/tools/fixtures), so every screen can be clicked through and screenshotted without the desktop.
 *
 *   ?mock                    paired with "Studio PC", online
 *   ?mock&state=<s>          unpaired | reconnecting | offline | restarted (bad token) | replaced
 *                            offline: a cold start with the PC off (saved copy and a few waiting changes)
 *   ?mock&tab=<t>            chats | inbox | usage | settings
 *   #chat=<id>               opens a chat (s-header: approval + question, s-agents: subagents, s-acp: streaming)
 *   &creatives=<mode>       the Creatives app's mode, as in renderer/dev/mockCreatives.ts (video, empty, error, ...)
 *   &scheduler=<mode>       the same for the Scheduler app (dev/mockScheduler.ts: empty, error)
 *   &apps=<a>                off (no app is turned on) | old (a Unify from before apps)
 *   one idle chat finishes a run right after connect, so it shows as unread ("Finished" in the Inbox)
 *   s-acp has a live browser card: a fake docs page drawn into a canvas (sharp 2x frames once the expanded card
 *   sets a viewport); taps leave red dots, drags scroll, the search box takes typing (tap answers browserFocus)
 *
 * It answers hello, subscribe, ping, outbox, offlineChats and the allowed posts (sendPrompt streams a short reply, approvals resolve,
 * rename / delete / new chat update the list).
 */
import type { BrowserState, BrowserUserInput, BrowserViewport } from '../../engine/browser/contract';
import type { CompanionClientEnvelope, CompanionOutboxOp, CompanionServerEnvelope } from '../../main/companion/protocol';
import { createMockCreatives } from '../../renderer/dev/mockCreatives';
import { createMockScheduler } from '../../renderer/dev/mockScheduler';
import { createMockTodo, type MockTodo } from '../../renderer/dev/mockTodo';
import type {
  SidebarHostMessage,
  SidebarSession,
  SidebarSubagent,
  SidebarTimelineItem,
  SidebarWebviewMessage,
} from '../../renderer/protocol';
import type { CompanionTransport } from './connection';
import { idbDelete, idbKeys, idbSet } from './idb';
import { mailboxKeys } from './offlineCore';

interface Fixture {
  extends?: string;
  messages?: SidebarHostMessage[];
}

const fixtures = import.meta.glob<Fixture>('../../renderer/tools/fixtures/{base,chatpane,chat-agents,chat-media}.json', {
  import: 'default',
  eager: true,
});

function fixture(name: string): Fixture {
  return fixtures[`../../renderer/tools/fixtures/${name}.json`] ?? {};
}

const minute = 60000;
const timeKeys = new Set(['updatedAt', 'resetsAt', 'fetchedAt', 'startedAt', 'endedAt', 'until']);

/** Fixture times are minutes relative to now (-42 = 42 minutes ago). */
function resolveTimes<T>(value: T, now: number): T {
  if (Array.isArray(value)) return value.map(item => resolveTimes(item, now)) as T;
  if (!value || typeof value !== 'object') return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    result[key] = timeKeys.has(key) && typeof item === 'number' && Math.abs(item) < 1e11 ? now + item * minute : resolveTimes(item, now);
  }
  return result as T;
}

function messagesOf(name: string): SidebarHostMessage[] {
  return resolveTimes(fixture(name).messages ?? [], Date.now());
}

function find<T extends SidebarHostMessage['type']>(messages: SidebarHostMessage[], type: T): Extract<SidebarHostMessage, { type: T }> | undefined {
  return messages.find(message => message.type === type) as Extract<SidebarHostMessage, { type: T }> | undefined;
}

interface ChatData {
  timeline: SidebarTimelineItem[];
  subagents: Record<string, SidebarSubagent>;
}

interface PendingApproval {
  sessionId: string;
  id: string;
  title: string;
  detail: string;
  canAlwaysAllow?: boolean;
}

/** The chats behind the creatives of dev/mockCreatives.ts. */
const creativeChats: Record<string, string> = {
  'chat-video': 'Golem fight video',
  'chat-1': 'Golem fight',
  'chat-2': 'Golem short cover',
  'chat-3': 'Hero close-up',
  'chat-4': 'Size comparison',
};

/** The fake engine's whole state. */
class MockEngine {
  sessions: SidebarSession[];
  chats = new Map<string, ChatData>();
  approvals: PendingApproval[] = [];
  questions: Extract<SidebarHostMessage, { type: 'questionRequest' }>[] = [];
  runStates = new Map<string, Extract<SidebarHostMessage, { type: 'runState' }>>();
  approvalMode = 'ask';
  base: SidebarHostMessage[];
  /** A chat that is running at connect and finishes just after, so it lands unread ("Finished" in the Inbox). */
  finishingChatId: string | undefined;
  /** Chats with a (fake) built-in browser. */
  browsers = new Map<string, MockBrowser>();
  todo: MockTodo;
  todoState: Extract<SidebarHostMessage, { type: 'todoState' }> = { type: 'todoState', boards: [] };
  /** Where the to-do board's changes go: the live socket. */
  publish: (message: SidebarHostMessage) => void = () => undefined;
  /** The phone names its own to-do items; the desktop mock does not, so its ids are swapped on the way out. */
  private itemIds = new Map<string, string>();
  private addedText = new Map<string, string>();
  /** Answer what the apps ask; false for every other message. */
  handleCreatives: (message: SidebarWebviewMessage) => boolean;
  handleScheduler: (message: SidebarWebviewMessage) => boolean;

  constructor(creativesMode: string | null, schedulerMode: string | null, private appsOn: boolean) {
    this.handleCreatives = createMockCreatives(message => this.publish(message), creativesMode);
    this.handleScheduler = createMockScheduler(message => this.publish(message), schedulerMode);
    this.todo = createMockTodo(message => {
      if (message.type !== 'todoState') return;
      for (const item of message.boards.flatMap(board => board.sections).flatMap(section => section.items)) {
        const wanted = this.addedText.get(item.text);
        if (wanted) {
          this.itemIds.set(item.id, wanted);
          this.addedText.delete(item.text);
        }
        item.id = this.itemIds.get(item.id) ?? item.id;
      }
      this.todoState = message;
      this.publish(message);
    }, undefined);
    this.todo.send();
    const now = Date.now();
    this.base = messagesOf('base');
    const header = messagesOf('chatpane');
    const agents = messagesOf('chat-agents');
    const media = messagesOf('chat-media');
    const baseSessions = find(this.base, 'sessionState')?.sessions ?? [];
    const extra = [
      ...(find(header, 'sessionState')?.sessions ?? []),
      ...(find(agents, 'sessionState')?.sessions ?? []),
      ...(find(media, 'sessionState')?.sessions ?? []),
    ];
    const byId = new Map<string, SidebarSession>();
    for (const session of [...extra, ...baseSessions]) if (!byId.has(session.id)) byId.set(session.id, session);
    this.sessions = [...byId.values()].sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0));

    for (const source of [header, agents, media]) {
      for (const message of source) {
        if (message.type !== 'timelineState') continue;
        this.chats.set(message.sessionId, { timeline: message.timeline, subagents: message.subagents });
      }
    }
    // Approval ids are global in the protocol; the two fixtures reuse "b1", so the agents chat gets its own.
    const agentsChat = this.chats.get('s-agents');
    if (agentsChat) {
      agentsChat.timeline = agentsChat.timeline.map(item => (item.id === 'approval:b1' ? { ...item, id: 'approval:b2', canAlwaysAllow: true } : item));
    }
    for (const [sessionId, chat] of this.chats) {
      for (const item of chat.timeline) {
        if (item.kind === 'approval' && item.status === 'pending') {
          this.approvals.push({ sessionId, id: item.id.slice('approval:'.length), title: item.title, detail: item.detail, canAlwaysAllow: item.canAlwaysAllow });
        }
        if (item.kind === 'question' && item.status === 'pending') {
          this.questions.push({ type: 'questionRequest', sessionId, id: item.id.slice('question:'.length), questions: item.questions });
        }
      }
    }
    this.chats.set('s-acp', {
      subagents: {},
      timeline: [
        { id: 'acp-u1', kind: 'message', role: 'user', text: 'The ACP init sometimes hangs for 30s on cold start. Find out why and fix it.' },
        {
          id: 'acp-a1',
          kind: 'message',
          role: 'assistant',
          text: 'The hang comes from `initialize` waiting on the **first** `session/new` reply. On a cold start the CLI downloads its runtime before answering, so the 30s timeout fires first.\n\nPlan:\n\n1. Send `initialize` and wait for its own reply only.\n2. Raise the cold-start timeout to 120s while the runtime downloads.\n3. Show "Updating agent runtime" in the status line meanwhile.',
        },
        { id: 'acp-t1', kind: 'tool', event: { id: 'acp-t1', kind: 'read', title: 'Read', detail: 'src/runtime/acp.ts', state: 'complete' } },
        { id: 'acp-t2', kind: 'tool', event: { id: 'acp-t2', kind: 'edit', title: 'Edited', detail: 'src/runtime/acp.ts', state: 'complete' } },
        { id: 'acp-a2', kind: 'message', role: 'assistant', text: 'Checking the protocol docs for the initialize handshake.' },
        { id: 'browser:acp', kind: 'browser', chatId: 's-acp', startedAt: now - 2 * minute, url: mockBrowserUrl, title: mockBrowserTitle },
      ],
    });
    this.browsers.set('s-acp', new MockBrowser('s-acp'));
    this.runStates.set('s-header', { type: 'runState', sessionId: 's-header', state: 'tool', label: 'Editing' });
    this.runStates.set('s-agents', { type: 'runState', sessionId: 's-agents', state: 'tool', label: 'Working' });
    this.sessions.push(...Object.entries(creativeChats).map(([id, name]) => ({
      id,
      name,
      updatedAt: now - 5 * minute,
      creative: true,
    } as SidebarSession)));
    this.finishingChatId = this.sessions.find(session => !session.creative && !this.chats.has(session.id) && !this.runStates.has(session.id))?.id;
    if (this.finishingChatId) {
      this.runStates.set(this.finishingChatId, { type: 'runState', sessionId: this.finishingChatId, state: 'tool', label: 'Testing' });
    }
  }

  handleTodo(message: { type: string; itemId?: string; text?: string }): void {
    if (message.type === 'todoAdd' && message.itemId) this.addedText.set(message.text!, message.itemId);
    const originalId = [...this.itemIds].find(([, given]) => given === message.itemId)?.[0] ?? message.itemId;
    this.todo.handle(message.type === 'todoReport'
      ? { ...message, type: 'todoTick', itemId: originalId, done: false } as never
      : { ...message, itemId: originalId } as never);
  }

  snapshot(): SidebarHostMessage[] {
    const keep = (type: SidebarHostMessage['type']) => this.base.filter(message => message.type === type);
    return [
      { type: 'sessionState', activeSessionId: this.sessions[0]?.id, sessions: this.sessions },
      ...keep('usageState'),
      // The real bridge does not forward accountsState yet (see the companion report); the mock does so Usage has names.
      ...keep('accountsState'),
      ...keep('modelState'),
      { type: 'unifyFeaturesState', features: { 'apps.creatives': this.appsOn, 'apps.scheduler': this.appsOn } },
      { type: 'agentRoster', agents: [] },
      { type: 'approvalState', mode: this.approvalMode as never },
      ...this.runStates.values(),
      ...this.approvals.map(approval => ({ type: 'approvalRequest' as const, ...approval })),
      ...this.questions,
      this.todoState,
    ];
  }
}

export interface MockOptions {
  /**
   * reconnecting: the first socket loads the chats then drops, and later sockets never open (the PC went away
   * mid-session). offline: no socket ever opens. restarted | replaced: the bridge denies the hello.
   */
  state?: string;
  /** See createMockCreatives. */
  creatives?: string | null;
  /** See createMockScheduler. */
  scheduler?: string | null;
  /** off: no app is turned on. old: a Unify from before apps. */
  apps?: string | null;
}

/* Fake built-in browser (protocol.ts "Browser"): one page drawn into a canvas, answering watch, viewport, commands
   and input so the phone's browser card can be clicked through. */

const mockBrowserUrl = 'https://agentclientprotocol.com/protocol/initialization';
const mockBrowserTitle = 'Initialization - Agent Client Protocol';
/** Without a viewport the PC sends preview-sized frames (640 wide, the desktop page's 16:10). */
const previewSize = { width: 640, height: 400 };
const headerHeight = 56;
const searchTop = 64;
const searchHeight = 40;
const contentHeight = 2200;

class MockBrowser {
  state: BrowserState;
  viewport: BrowserViewport | undefined;
  scrollY = 0;
  searchFocused = false;
  typed = '';
  /** Recent taps in page coordinates (CSS px, document space), newest last. */
  taps: { x: number; y: number }[] = [];
  canvas = document.createElement('canvas');

  constructor(chatId: string) {
    this.state = {
      chatId,
      open: true,
      url: mockBrowserUrl,
      title: mockBrowserTitle,
      loading: false,
      canGoBack: true,
      canGoForward: false,
      tabCount: 1,
      activeTab: 0,
    };
  }

  size(): BrowserViewport {
    return this.viewport ?? previewSize;
  }

  /** Fixed header (with the search box) over a long scrolling article; the tap points drawn where they landed. */
  frame(): string {
    const { width, height } = this.size();
    const scale = this.viewport ? 2 : 1;
    this.canvas.width = Math.round(width * scale);
    this.canvas.height = Math.round(height * scale);
    const context = this.canvas.getContext('2d')!;
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);

    // Article, scrolled.
    context.save();
    context.translate(0, -this.scrollY);
    const margin = 20;
    let y = headerHeight + searchHeight + 56;
    context.fillStyle = '#111827';
    context.font = '600 24px system-ui, sans-serif';
    context.fillText(this.typed && !this.searchFocused ? `Results for "${this.typed}"` : 'Initialization', margin, y);
    y += 28;
    for (let section = 0; section < 14; section += 1) {
      context.fillStyle = '#1f2937';
      context.font = '600 17px system-ui, sans-serif';
      context.fillText(`${section + 1}. ${['Handshake', 'Capabilities', 'Session setup', 'Timeouts', 'Errors'][section % 5]}`, margin, y + 24);
      y += 40;
      context.fillStyle = '#d1d5db';
      for (let line = 0; line < 5; line += 1) {
        const lineWidth = (width - margin * 2) * (line === 4 ? 0.55 : 0.92 - ((line * 7 + section * 3) % 10) / 60);
        context.fillRect(margin, y, lineWidth, 9);
        y += 18;
      }
      y += 16;
    }
    context.fillStyle = 'rgba(239, 68, 68, 0.85)';
    for (const tap of this.taps) {
      context.beginPath();
      context.arc(tap.x, tap.y, 7, 0, Math.PI * 2);
      context.fill();
    }
    context.restore();

    // Header and search box stay put.
    context.fillStyle = '#f8fafc';
    context.fillRect(0, 0, width, headerHeight + searchHeight + 16);
    context.fillStyle = '#e5e7eb';
    context.fillRect(0, headerHeight + searchHeight + 16, width, 1);
    context.fillStyle = '#4f46e5';
    context.font = '700 18px system-ui, sans-serif';
    context.fillText('ACP Docs', margin, 38);
    context.fillStyle = '#ffffff';
    context.strokeStyle = this.searchFocused ? '#4f46e5' : '#d1d5db';
    context.lineWidth = this.searchFocused ? 2 : 1;
    context.beginPath();
    context.roundRect(margin, searchTop, width - margin * 2, searchHeight, 8);
    context.fill();
    context.stroke();
    context.font = '16px system-ui, sans-serif';
    context.fillStyle = this.typed ? '#111827' : '#9ca3af';
    const shown = this.typed || 'Search docs';
    context.fillText(shown, margin + 12, searchTop + 26);
    if (this.searchFocused) {
      const caretX = margin + 12 + (this.typed ? context.measureText(this.typed).width + 1 : 0);
      context.fillStyle = '#4f46e5';
      context.fillRect(caretX, searchTop + 10, 1.5, 20);
    }
    return this.canvas.toDataURL('image/jpeg', 0.82);
  }

  maxScroll(): number {
    return Math.max(0, contentHeight - this.size().height);
  }

  /** Applies one input; answers whether the search box (the page's one editable) now has focus, for taps. */
  input(input: BrowserUserInput): boolean | undefined {
    const { width, height } = this.size();
    switch (input.type) {
      case 'tap': {
        const x = input.x * width;
        const y = input.y * height;
        const inHeader = y < headerHeight + searchHeight + 16;
        this.searchFocused = y >= searchTop && y <= searchTop + searchHeight && x >= 20 && x <= width - 20;
        if (!inHeader) {
          this.taps = [...this.taps.slice(-5), { x, y: y + this.scrollY }];
        }
        return this.searchFocused;
      }
      case 'scroll':
        this.scrollY = Math.min(this.maxScroll(), Math.max(0, this.scrollY + input.deltaY * height));
        return undefined;
      case 'text':
        if (this.searchFocused) this.typed += input.text;
        return undefined;
      case 'key':
        if (!this.searchFocused) return undefined;
        if (input.key === 'Backspace') this.typed = [...this.typed].slice(0, -1).join('');
        if (input.key === 'Enter') {
          this.searchFocused = false;
          this.scrollY = 0;
          this.state = { ...this.state, url: `https://agentclientprotocol.com/search?q=${encodeURIComponent(this.typed)}` };
        }
        return undefined;
    }
  }
}

/** What the phone would have kept from an earlier visit, plus a few changes still waiting for the PC. */
async function seedOffline(engine: MockEngine): Promise<void> {
  const owner = (await mailboxKeys('mock-token')).id;
  for (const key of await idbKeys()) await idbDelete(key);
  // The to-do mock answers after a moment.
  await new Promise<void>(resolve => {
    engine.publish = () => resolve();
    engine.todo.send();
  });
  const now = Date.now();
  const scheduled: SidebarHostMessage = {
    type: 'scheduledPromptsState',
    prompts: [{ id: 'sched-1', chatId: 's-acp', prompt: 'Run the cold start test again', dueAt: now + 180 * minute, createdAt: now - 90 * minute }],
  };
  const globals = [...engine.snapshot(), scheduled].filter(message => message.type !== 'approvalRequest' && message.type !== 'questionRequest');
  await idbSet('saved', {
    owner,
    globals: Object.fromEntries(globals.map(message => [message.type === 'runState' ? `run:${message.sessionId}` : message.type, message])),
    mediaBase: 'https://mock.trycloudflare.com/media',
    lastOnlineAt: now - 42 * minute,
  });
  for (const [chatId, chat] of engine.chats) {
    await idbSet(`chat:${chatId}`, {
      chatId,
      updatedAt: engine.sessions.find(session => session.id === chatId)?.updatedAt ?? 0,
      messages: [{ type: 'timelineState', sessionId: chatId, timeline: chat.timeline, subagents: chat.subagents }],
      owner,
    });
  }
  const board = engine.todoState.boards[0];
  const section = board.sections[0];
  const newChat = 's-offline-new';
  const project = engine.sessions.find(session => session.project?.name === 'Unify')?.project;
  const posts: Record<string, unknown>[] = [
    { type: 'sendPrompt', chatId: 's-acp', prompt: 'Also log how long the runtime download takes.' },
    { type: 'newSession', project, id: newChat, background: true },
    { type: 'sendPrompt', chatId: newChat, prompt: 'Sketch a settings page for notification sounds' },
    { type: 'todoTick', project: board.project, sectionId: section.id, itemId: section.items[1].id, done: true },
  ];
  await idbSet('outbox', {
    owner,
    ops: posts.map((message, index) => ({ id: `mock-op-${index}`, at: now - (posts.length - index) * minute, message })),
  });
}

/** A fake WebSocket talking to one shared MockEngine. */
export async function createMockTransportFactory(options: MockOptions): Promise<(url: string) => CompanionTransport> {
  const engine = new MockEngine(options.creatives ?? null, options.scheduler ?? null, options.apps !== 'off');
  if (options.state === 'offline') await seedOffline(engine);
  let socketCount = 0;
  return () => {
    socketCount += 1;
    return new MockSocket(engine, options, socketCount === 1);
  };
}

class MockSocket implements CompanionTransport {
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  private subscribed: string | null = null;
  private timers: number[] = [];

  constructor(private engine: MockEngine, private options: MockOptions, firstSocket: boolean) {
    const goesAway = options.state === 'reconnecting';
    const unreachable = options.state === 'offline' || (goesAway && !firstSocket);
    if (goesAway && firstSocket) {
      window.setTimeout(() => {
        this.readyState = 3;
        this.onclose?.(new CloseEvent('close'));
      }, 400);
    }
    window.setTimeout(() => {
      if (unreachable) {
        this.readyState = 3;
        this.onclose?.(new CloseEvent('close'));
        return;
      }
      this.readyState = 1;
      this.onopen?.(new Event('open'));
    }, unreachable ? 30 : 60);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    for (const timer of this.timers) window.clearTimeout(timer);
    window.setTimeout(() => this.onclose?.(new CloseEvent('close')), 0);
  }

  send(data: string): void {
    const envelope = JSON.parse(data) as CompanionClientEnvelope;
    window.setTimeout(() => this.handle(envelope), 20);
  }

  private reply(envelope: CompanionServerEnvelope): void {
    if (this.readyState !== 1) return;
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(envelope) }));
  }

  private host(message: SidebarHostMessage): void {
    this.reply({ type: 'host', message });
  }

  private later(after: number, run: () => void): void {
    this.timers.push(window.setTimeout(run, after));
  }

  private finishRunSoon(): void {
    const chatId = this.engine.finishingChatId;
    if (!chatId) return;
    this.later(250, () => {
      this.engine.runStates.delete(chatId);
      this.engine.finishingChatId = undefined;
      this.host({ type: 'runState', sessionId: chatId, state: 'idle' });
    });
  }

  private handle(envelope: CompanionClientEnvelope): void {
    const engine = this.engine;
    switch (envelope.type) {
      case 'hello':
        if (this.options.state === 'restarted' || this.options.state === 'replaced') {
          this.reply({ type: 'denied', reason: this.options.state === 'restarted' ? 'bad-token' : 'replaced' });
          this.close();
          return;
        }
        this.reply({
          type: 'welcome',
          host: { name: 'Studio PC', version: '1.2.0' },
          snapshot: engine.snapshot(),
          ...(this.options.apps === 'old' ? {} : { apps: ['creatives', 'scheduler'] }),
          mediaBase: 'https://mock.trycloudflare.com/media',
          vapidPublicKey: 'BMockVapidKeyMockVapidKeyMockVapidKeyMockVapidKeyMockVapidKeyMockVapidKeyMockVapidKeyMock',
        });
        engine.publish = message => this.host(message);
        this.finishRunSoon();
        return;
      case 'outbox':
        this.applyOutbox(envelope.ops);
        return;
      case 'offlineChats':
        for (const chatId of envelope.chatIds) {
          const chat = engine.chats.get(chatId) ?? { timeline: [], subagents: {} };
          this.reply({
            type: 'offlineChat',
            chatId,
            messages: [{ type: 'timelineState', sessionId: chatId, timeline: chat.timeline, subagents: chat.subagents }],
          });
        }
        return;
      case 'ping':
        this.reply({ type: 'pong' });
        return;
      case 'push':
        console.info('[mock] push subscription', envelope.subscription);
        return;
      case 'subscribe': {
        this.subscribed = envelope.chatId;
        if (!envelope.chatId) return;
        // The Creatives mock sends the timelines of its own chats.
        if (engine.sessions.some(session => session.creative && session.id === envelope.chatId)) {
          this.host({ type: 'chatLoaded', sessionId: envelope.chatId });
          return;
        }
        const chat = engine.chats.get(envelope.chatId) ?? { timeline: [], subagents: {} };
        this.host({ type: 'timelineState', sessionId: envelope.chatId, timeline: chat.timeline, subagents: chat.subagents });
        this.host({ type: 'chatLoaded', sessionId: envelope.chatId });
        const browser = engine.browsers.get(envelope.chatId);
        if (browser) this.reply({ type: 'browserState', state: browser.state });
        return;
      }
      case 'post':
        this.handlePost(envelope.message);
        return;
      case 'watchApp':
        console.info('[mock] app on screen', envelope.app);
        return;
      case 'browserWatch': {
        const browser = engine.browsers.get(envelope.chatId);
        if (!browser) return;
        if (envelope.watching) this.watching.add(envelope.chatId);
        else this.watching.delete(envelope.chatId);
        this.reply({ type: 'browserState', state: browser.state });
        this.sendFrameSoon(envelope.chatId);
        return;
      }
      case 'browserViewport': {
        const browser = engine.browsers.get(envelope.chatId);
        if (!browser) return;
        browser.viewport = envelope.viewport ?? undefined;
        browser.scrollY = Math.min(browser.scrollY, browser.maxScroll());
        this.sendFrameSoon(envelope.chatId);
        return;
      }
      case 'browserCommand':
        this.handleBrowserCommand(envelope.chatId, envelope.command);
        return;
      case 'browserInput': {
        const browser = engine.browsers.get(envelope.chatId);
        if (!browser || !browser.state.open) return;
        const urlBefore = browser.state.url;
        const editable = browser.input(envelope.input);
        if (envelope.input.type === 'tap') this.reply({ type: 'browserFocus', chatId: envelope.chatId, editable: !!editable });
        if (browser.state.url !== urlBefore) this.reply({ type: 'browserState', state: browser.state });
        this.sendFrameSoon(envelope.chatId);
        return;
      }
    }
  }

  private applyOutbox(ops: CompanionOutboxOp[]): void {
    for (const op of ops) this.handlePost(op.message);
    this.reply({ type: 'outboxAck', ids: ops.map(op => op.id) });
  }

  private watching = new Set<string>();
  private frameTimers = new Map<string, number>();

  /** Coalesces changes into one frame (~60 ms, a bit quicker than the PC's ~4/s so drags read in the mock). */
  private sendFrameSoon(chatId: string): void {
    if (this.frameTimers.has(chatId)) return;
    const timer = window.setTimeout(() => {
      this.frameTimers.delete(chatId);
      const browser = this.engine.browsers.get(chatId);
      if (!browser || !this.watching.has(chatId)) return;
      this.reply({ type: 'browserFrame', chatId, dataUrl: browser.frame() });
    }, 60);
    // Not in `timers`: a cancelled run must not leave the chat without frames (reply() drops them once closed).
    this.frameTimers.set(chatId, timer);
  }

  private handleBrowserCommand(chatId: string, command: Extract<CompanionClientEnvelope, { type: 'browserCommand' }>['command']): void {
    const browser = this.engine.browsers.get(chatId);
    if (!browser) return;
    const publish = (next: Partial<BrowserState>) => {
      browser.state = { ...browser.state, ...next };
      this.reply({ type: 'browserState', state: browser.state });
    };
    switch (command.type) {
      case 'close':
        publish({ open: false, loading: false });
        return;
      case 'navigate':
      case 'reload':
      case 'back':
      case 'forward': {
        const url = command.type === 'navigate' ? command.url : command.type === 'back' ? mockBrowserUrl : browser.state.url;
        browser.scrollY = 0;
        publish({
          url,
          loading: true,
          canGoBack: command.type !== 'back',
        });
        this.later(600, () => {
          publish({ loading: false });
          this.sendFrameSoon(chatId);
        });
        return;
      }
      default:
        console.info('[mock] browser command', command);
    }
  }

  private handlePost(message: Extract<CompanionClientEnvelope, { type: 'post' }>['message']): void {
    const engine = this.engine;
    if (message.type.startsWith('todo')) {
      engine.handleTodo(message as Parameters<MockEngine['handleTodo']>[0]);
      return;
    }
    if (engine.handleCreatives(message as SidebarWebviewMessage)) return;
    if (engine.handleScheduler(message as SidebarWebviewMessage)) return;
    switch (message.type) {
      case 'sendPrompt': {
        const chatId = (message as { chatId?: string }).chatId;
        if (!chatId) return;
        this.host({ type: 'userMessage', sessionId: chatId, text: message.prompt });
        this.host({ type: 'runState', sessionId: chatId, state: 'thinking' });
        const reply =
          'Looking at it now. The phone sent this prompt through the **mock bridge**, so this reply is canned:\n\n' +
          '- Streaming text arrives in small deltas, like the desktop.\n- Markdown, `code` and lists render with the desktop renderer.\n\n' +
          '```ts\nconst ready = await bridge.hello(token);\n```\n\nDone.';
        const words = reply.split(/(?<=\s)/);
        let at = 500;
        for (const word of words) {
          at += 35;
          this.later(at, () => this.host({ type: 'assistantDelta', sessionId: chatId, text: word }));
        }
        this.later(at + 200, () => {
          this.host({ type: 'assistantMessage', sessionId: chatId, text: reply });
          this.host({ type: 'runState', sessionId: chatId, state: 'idle' });
        });
        return;
      }
      case 'cancel': {
        const chatId = (message as { chatId?: string }).chatId;
        for (const timer of this.timers) window.clearTimeout(timer);
        if (chatId) this.host({ type: 'runState', sessionId: chatId, state: 'idle' });
        return;
      }
      case 'approvalResponse': {
        const approval = engine.approvals.find(item => item.id === message.id);
        if (!approval) return;
        engine.approvals = engine.approvals.filter(item => item !== approval);
        this.host({ type: 'approvalResolved', sessionId: approval.sessionId, id: approval.id, allowed: message.allow });
        return;
      }
      case 'questionResponse': {
        const question = engine.questions.find(item => item.id === message.id);
        if (!question) return;
        engine.questions = engine.questions.filter(item => item !== question);
        this.host({ type: 'questionResolved', sessionId: question.sessionId, id: question.id, answers: message.answers });
        return;
      }
      case 'newSession': {
        const id = message.id || `s-${Date.now()}`;
        engine.sessions = [{ id, name: 'New chat', updatedAt: Date.now(), project: message.project }, ...engine.sessions];
        engine.chats.set(id, { timeline: [], subagents: {} });
        this.host({ type: 'sessionState', activeSessionId: engine.sessions[1]?.id, sessions: engine.sessions });
        return;
      }
      case 'renameSession':
        engine.sessions = engine.sessions.map(session => (session.id === message.sessionId ? { ...session, name: message.name } : session));
        this.host({ type: 'sessionState', activeSessionId: engine.sessions[0]?.id, sessions: engine.sessions });
        return;
      case 'deleteSession':
        engine.sessions = engine.sessions.filter(session => session.id !== message.sessionId);
        this.host({ type: 'sessionDeleted', sessionId: message.sessionId });
        this.host({ type: 'sessionState', activeSessionId: engine.sessions[0]?.id, sessions: engine.sessions });
        return;
      case 'setApproval':
        engine.approvalMode = message.mode;
        this.host({ type: 'approvalState', mode: message.mode });
        return;
      case 'setUnifyFeature':
        // Shut down PC: armed at once; the countdown starts 3 s later (the real PC waits for every task to finish).
        if (message.id !== 'power.shutdownWhenIdle') return;
        this.host({ type: 'shutdownArmed', armed: message.value === true });
        if (message.value !== true) return;
        for (let second = 60; second >= 50; second -= 1) {
          this.later(3000 + (60 - second) * 1000, () => this.host({ type: 'shutdownCountdown', secondsLeft: second }));
        }
        return;
      case 'cancelShutdown':
        for (const timer of this.timers) window.clearTimeout(timer);
        this.host({ type: 'shutdownCancelled' });
        return;
      default:
        console.info('[mock] post', message);
    }
  }
}
