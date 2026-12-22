/** Plain words for what a check is, when it runs and how it is doing. */
import { createSignal } from 'solid-js';
import type { CheckOutcome, CheckState, CheckSummary } from '@engine/checks/types';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const [now, setNow] = createSignal(Date.now());
window.setInterval(() => setNow(Date.now()), 30_000);

export function ago(at: number | undefined): string {
  if (!at) return '';
  const elapsed = Math.max(0, now() - at);
  if (elapsed < minute) return 'just now';
  if (elapsed < hour) return `${Math.floor(elapsed / minute)} min ago`;
  if (elapsed < day) return `${Math.floor(elapsed / hour)} h ago`;
  const days = Math.floor(elapsed / day);
  if (days < 7) return days === 1 ? 'yesterday' : `${days} days ago`;
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function seconds(total: number): string {
  if (total < 60) return `${total} second${total === 1 ? '' : 's'}`;
  const minutes = Math.round((total / 60) * 10) / 10;
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

export function times(count: number): string {
  return count === 1 ? 'once' : `${count} times`;
}

function list(words: string[], joiner: 'and' | 'or'): string {
  if (words.length < 2) return words.join('');
  return `${words.slice(0, -1).join(', ')} ${joiner} ${words[words.length - 1]}`;
}

/** "When .luau files in src change". Falls back to the pattern itself when it has no simple reading. */
export function whenText(patterns: readonly string[]): string {
  // Folder → the kinds of file wanted in it, so "src/**/*.ts" and "src/**/*.tsx" read as one phrase.
  const folders = new Map<string, string[]>();
  const single: string[] = [];
  for (const pattern of patterns) {
    const match = /^(?:([^*?{}[\]]+?)\/)?(?:\*\*\/)?(\*\*|\*|\*\.(?:[\w.]+|\{[\w.,]+\}))$/.exec(pattern);
    if (!match) {
      single.push(pattern.replace(/^\*\*\//, ''));
      continue;
    }
    const folder = match[1] ?? '';
    const tail = match[2];
    const kinds = tail === '*' || tail === '**' ? [''] : tail.slice(2).replace(/[{}]/g, '').split(',').map(kind => `.${kind}`);
    folders.set(folder, [...(folders.get(folder) ?? []), ...kinds]);
  }
  const phrases = [...folders].map(([folder, kinds]) => {
    const what = kinds.includes('') ? 'files' : `${list(kinds, 'and')} files`;
    if (!folder) return what === 'files' ? 'any file' : what;
    return `${what} in ${folder}`;
  });
  const all = [...phrases, ...single];
  if (!all.length) return 'When files change';
  const shown = all.length > 3 ? [...all.slice(0, 2), `${all.length - 2} more`] : all;
  const singular = shown.every(part => part === 'any file' || (single.includes(part) && !/[*?]/.test(part)));
  return `When ${list(shown, 'or')} ${singular ? 'changes' : 'change'}`;
}

export function checkName(item: CheckSummary): string {
  return item.definition?.name || item.id.slice(item.id.indexOf(':') + 1);
}

/** States that wait on the user; they sort to the top of their group. */
const attentionOrder: CheckState[] = ['needsApproval', 'invalid', 'paused', 'failed'];

export function needsUser(item: CheckSummary): boolean {
  return attentionOrder.includes(item.state);
}

export function compareChecks(first: CheckSummary, second: CheckSummary): number {
  const rank = (item: CheckSummary) => {
    const index = attentionOrder.indexOf(item.state);
    return index < 0 ? attentionOrder.length : index;
  };
  return rank(first) - rank(second) || checkName(first).localeCompare(checkName(second));
}

export function stateLabel(item: CheckSummary): string {
  const when = ago(item.lastRun?.endedAt);
  switch (item.state) {
    case 'passed':
      return when ? `Passed ${when}` : 'Passed';
    case 'failed':
      return when ? `Failed ${when}` : 'Failed';
    case 'idle':
      return 'Never ran';
    case 'running':
      return 'Running';
    case 'paused':
      return 'Paused';
    case 'off':
      return 'Off';
    case 'needsApproval':
      return 'Needs your OK';
    case 'invalid':
      return 'Broken file';
  }
}

export const outcomeLabels: Record<CheckOutcome, string> = {
  passed: 'Passed',
  fixed: 'Fixed by the agent',
  failed: 'Failed',
  timedOut: 'Took too long',
  cancelled: 'Stopped',
  skipped: 'Skipped',
};

/** The one calm line at the top of the list. */
export function summaryLine(items: readonly CheckSummary[]): { state: CheckState; text: string } {
  const total = `${items.length} check${items.length === 1 ? '' : 's'}`;
  const waiting = items.filter(needsUser).length;
  if (waiting) return { state: 'failed', text: `${total}, ${waiting} need${waiting === 1 ? 's' : ''} you` };
  const running = items.filter(item => item.state === 'running').length;
  if (running) return { state: 'running', text: `${total}, ${running} running` };
  const on = items.filter(item => item.state !== 'off');
  if (!on.length) return { state: 'off', text: `${total}, all off` };
  if (on.every(item => item.state === 'passed')) {
    return { state: 'passed', text: `${total}, ${on.length === items.length ? 'all passing' : 'every active one passing'}` };
  }
  return { state: 'idle', text: `${total}, none failing` };
}
