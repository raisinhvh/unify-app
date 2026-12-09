import type { SidebarHostMessage } from './view';

type TextDelta = Extract<SidebarHostMessage, { type: 'assistantDelta' | 'subagentEvent' }>;

function appendable(message: SidebarHostMessage): message is TextDelta {
  if (message.type === 'assistantDelta') return true;
  if (message.type !== 'subagentEvent' || !message.text) return false;
  // Other subagent fields can change state or replace a tool; only pure text appends commute.
  return Object.keys(message).every(key => ['type', 'sessionId', 'agentId', 'messageId', 'role', 'text'].includes(key));
}

function sameEntry(left: TextDelta, right: TextDelta): boolean {
  if (left.type !== right.type || left.sessionId !== right.sessionId) return false;
  if (left.type === 'assistantDelta' && right.type === 'assistantDelta') return left.entryId === right.entryId;
  return left.type === 'subagentEvent' && right.type === 'subagentEvent'
    && left.agentId === right.agentId && left.messageId === right.messageId && left.role === right.role;
}

/** Buffers only consecutive appends; every other event synchronously drains before delivery. */
export class SidebarDeltaCoalescer {
  private pending?: TextDelta;
  private chunks: string[] = [];
  private timer?: ReturnType<typeof setTimeout>;

  public constructor(private readonly emit: (message: SidebarHostMessage) => Thenable<boolean> | undefined, private readonly delay = 33) {}

  public post(message: SidebarHostMessage): Thenable<boolean> | undefined {
    if (appendable(message)) {
      if (this.pending && !sameEntry(this.pending, message)) this.flush();
      if (!this.pending) {
        this.pending = message;
        this.timer = setTimeout(() => this.flush(), this.delay);
      } else this.chunks.push(message.text || '');
      return undefined;
    }
    this.flush();
    return this.emit(message);
  }

  public flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    const text = this.chunks.length ? pending.text + this.chunks.join('') : pending.text;
    this.chunks = [];
    void this.emit({ ...pending, text } as SidebarHostMessage);
  }
}
