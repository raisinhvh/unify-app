/**
 * Which tool calls of a Claude Code message are really running. Claude Code reports every call of a message at once
 * but runs them in order: only calls it knows to be read-only run side by side, so any other call waits until the ones
 * before it finish. Without this a quick command behind a long call looks like a command that hangs.
 */
import { WAIT_SUBAGENTS } from './delegation';
import { WAIT_WORKFLOWS } from '../workflows/types';

/** How long a call is held before it is shown as waiting, and before a wait tool gives way to it. */
export const HELD_AFTER_MS = 1_500;

const UNIFY_TOOL = /^mcp__unify__/;

/** Unify tools whose only work is waiting; they can stop early and be called again. */
const WAIT_TOOLS = new Set<string>([WAIT_SUBAGENTS, WAIT_WORKFLOWS]);

/** Calls that run side by side: Claude Code's own read-only tools and the Unify tools marked readOnlyHint. */
const SIDE_BY_SIDE = new Set<string>([
  'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'ToolSearch', 'Agent', 'Task',
  ...[
    'batch', 'delegate_task', 'list_subagents', 'list_locked_files', 'read_chat_history', 'ask_questions',
    'list_agents', 'read_messages', 'send_message', 'generate_image', 'generate_sound',
    ...WAIT_TOOLS,
  ].map(name => `mcp__unify__${name}`),
]);

interface QueuedCall {
  id: string;
  name: string;
  message: string;
  since: number;
}

export class ToolQueue {
  /** Unfinished calls in the order Claude sent them. */
  private calls: QueuedCall[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  add(id: string, name: string, message: string): void {
    if (this.calls.some(call => call.id === id)) return;
    this.calls.push({ id, name, message, since: this.now() });
  }

  finish(id: string): void {
    this.calls = this.calls.filter(call => call.id !== id);
  }

  clear(): void {
    this.calls = [];
  }

  /** The name of the call this one waits for, or undefined when it can run. */
  blocker(id: string): string | undefined {
    const call = this.calls.find(item => item.id === id);
    return call && this.blockers(call)[0]?.name;
  }

  /** Every held call with the name of the call it waits for. */
  held(): Map<string, string> {
    const held = new Map<string, string>();
    for (const call of this.calls) {
      const blocker = this.blockers(call)[0];
      if (blocker) held.set(call.id, blocker.name);
    }
    return held;
  }

  /** True when a call has been held for a moment by nothing but wait tools, so a wait should give way to it. */
  waitHoldsCalls(): boolean {
    return this.calls.some(call => {
      if (this.now() - call.since < HELD_AFTER_MS) return false;
      const blockers = this.blockers(call);
      return blockers.length > 0 && blockers.every(item => WAIT_TOOLS.has(item.name.replace(UNIFY_TOOL, '')));
    });
  }

  private blockers(call: QueuedCall): QueuedCall[] {
    const before = this.calls.slice(0, this.calls.indexOf(call)).filter(item => item.message === call.message);
    return before.filter(item => !(SIDE_BY_SIDE.has(call.name) && SIDE_BY_SIDE.has(item.name)));
  }
}

/** Told to the agent when a wait ends early for the calls it was holding. */
export const WAIT_GAVE_WAY = 'Stopped waiting: the other calls in your message could not start until this one returned. Call it again in a message of its own to keep waiting.';
