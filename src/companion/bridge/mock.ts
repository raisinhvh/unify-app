/**
 * DEV ONLY (`?mock`). A fake desktop bridge behind the WebSocket interface, fed from the renderer's fixtures
 * (src/renderer/tools/fixtures), so every screen can be clicked through and screenshotted without the desktop.
 *
 *   ?mock                    paired with "Studio PC", online
 *   ?mock&state=<s>          unpaired | reconnecting | offline | restarted (bad token) | replaced
 *   ?mock&tab=<t>            chats | inbox | usage | settings
 *   #chat=<id>               opens a chat (s-header: approval + question, s-agents: subagents, s-acp: streaming)
 *   one idle chat finishes a run right after connect, so it shows as unread ("Finished" in the Inbox)
 *
 * It answers hello, subscribe, ping and the allowed posts (sendPrompt streams a short reply, approvals resolve,
 * rename / delete / new chat update the list).
 */
import type { CompanionClientEnvelope, CompanionServerEnvelope } from '../../main/companion/protocol';
import type { SidebarHostMessage, SidebarSession, SidebarTimelineItem, SidebarSubagent } from '../../renderer/protocol';
import type { CompanionTransport } from './connection';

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

  constructor() {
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
      ],
    });
    this.runStates.set('s-header', { type: 'runState', sessionId: 's-header', state: 'tool', label: 'Editing' });
    this.runStates.set('s-agents', { type: 'runState', sessionId: 's-agents', state: 'tool', label: 'Working' });
    this.finishingChatId = this.sessions.find(session => !this.chats.has(session.id) && !this.runStates.has(session.id))?.id;
    if (this.finishingChatId) {
      this.runStates.set(this.finishingChatId, { type: 'runState', sessionId: this.finishingChatId, state: 'tool', label: 'Testing' });
    }
    void now;
  }

  snapshot(): SidebarHostMessage[] {
    const keep = (type: SidebarHostMessage['type']) => this.base.filter(message => message.type === type);
    return [
      { type: 'sessionState', activeSessionId: this.sessions[0]?.id, sessions: this.sessions },
      ...keep('usageState'),
      // The real bridge does not forward accountsState yet (see the companion report); the mock does so Usage has names.
      ...keep('accountsState'),
      ...keep('modelState'),
      { type: 'agentRoster', agents: [] },
      { type: 'approvalState', mode: this.approvalMode as never },
      ...this.runStates.values(),
      ...this.approvals.map(approval => ({ type: 'approvalRequest' as const, ...approval })),
      ...this.questions,
    ];
  }
}

export interface MockOptions {
  /**
   * reconnecting | offline: the first socket loads the chats then drops, and later sockets never open (the PC went away
   * mid-session). restarted | replaced: the bridge denies the hello.
   */
  state?: string;
}

/** A fake WebSocket talking to one shared MockEngine. */
export function createMockTransportFactory(options: MockOptions): (url: string) => CompanionTransport {
  const engine = new MockEngine();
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
    const goesAway = options.state === 'reconnecting' || options.state === 'offline';
    const unreachable = goesAway && !firstSocket;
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
          mediaBase: 'https://mock.trycloudflare.com/media',
          vapidPublicKey: 'BMockVapidKeyMockVapidKeyMockVapidKeyMockVapidKeyMockVapidKeyMockVapidKeyMockVapidKeyMock',
        });
        this.finishRunSoon();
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
        const chat = engine.chats.get(envelope.chatId) ?? { timeline: [], subagents: {} };
        this.host({ type: 'timelineState', sessionId: envelope.chatId, timeline: chat.timeline, subagents: chat.subagents });
        this.host({ type: 'chatLoaded', sessionId: envelope.chatId });
        return;
      }
      case 'post':
        this.handlePost(envelope.message);
        return;
    }
  }

  private handlePost(message: Extract<CompanionClientEnvelope, { type: 'post' }>['message']): void {
    const engine = this.engine;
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
      default:
        console.info('[mock] post', message);
    }
  }
}
