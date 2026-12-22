/** The loop rules (see types.ts) as pure decisions: whether a failure goes back to the agent, and what is remembered. */
import { createHash } from 'node:crypto';
import { CHECK_LIMITS, type CheckRunRecord } from './types';

/** What one check did since the user's last message. */
export interface Attempts {
  /** Times it sent the agent back. */
  attempts: number;
  lastSignature?: string;
  /** This message already counts toward the pause. */
  counted: boolean;
}

/** What is remembered between messages. */
export interface Remembered {
  /** Signature of the failure Unify stopped on. */
  known?: string;
  /** User messages in a row on which it stopped. */
  streak: number;
  paused: boolean;
}

export type StopReason = NonNullable<CheckRunRecord['stopped']>;

export interface Decision {
  /** Absent: send the agent back. */
  stop?: StopReason;
  pausedNow: boolean;
  message: Attempts;
  remembered: Remembered;
}

export const freshAttempts = (): Attempts => ({ attempts: 0, counted: false });

export function decideFailure(signature: string, maxFixes: number, message: Attempts, remembered: Remembered): Decision {
  const stop: StopReason | undefined = !message.attempts && remembered.known === signature ? 'knownFailure'
    : message.attempts && message.lastSignature === signature ? 'sameFailure'
    : message.attempts >= maxFixes ? 'maxFixes'
    : undefined;
  if (!stop) {
    return {
      pausedNow: false,
      message: { ...message, attempts: message.attempts + 1, lastSignature: signature },
      remembered: { ...remembered, known: remembered.known === signature ? signature : undefined },
    };
  }
  const streak = remembered.streak + (message.counted ? 0 : 1);
  const paused = remembered.paused || streak >= CHECK_LIMITS.pauseAfter;
  return {
    stop,
    pausedNow: paused && !remembered.paused,
    message: { ...message, lastSignature: signature, counted: true },
    remembered: { known: signature, streak, paused },
  };
}

/** A pass forgets the failure; only a run the user asked for lifts a pause. */
export function afterPass(remembered: Remembered, manual: boolean): Remembered {
  return { streak: 0, paused: manual ? false : remembered.paused };
}

/**
 * Identifies a failure across runs: the same errors give the same value although durations, timestamps, temp paths,
 * colours and line numbers moved.
 */
export function failureSignature(output: string, exitCode: number | null, roots: string[] = [], truncated = false): string {
  let text = output.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?)/g, '');
  // The kept tail starts wherever the limit fell.
  if (truncated) text = text.slice(text.indexOf('\n') + 1);
  text = text
    .replace(/(?:[A-Za-z]:)?[\\/](?:[^\s"'():]+[\\/])*?(?:Temp|tmp|var[\\/]folders)[\\/][^\s"'():]+/gi, '<temp>')
    .replaceAll('\\', '/');
  for (const root of roots) {
    const escaped = root.replaceAll('\\', '/').replace(/\/$/, '').replace(/[.*+?^${}()|[\]]/g, '\\$&');
    if (escaped) text = text.replace(new RegExp(`${escaped}/?`, process.platform === 'win32' ? 'gi' : 'g'), '');
  }
  text = text
    .replace(/\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?/g, '<date>')
    .replace(/\b\d{1,2}:\d\d:\d\d(?:[.,]\d+)?(?:\s?[AP]M)?\b/g, '<time>')
    .replace(/\b\d+(?:[.,]\d+)?\s?(?:ms|µs|us|ns|s|secs?|seconds?|m|mins?|minutes?)\b/g, '<duration>')
    .replace(/:\d+(?::\d+)?(?:-\d+(?::\d+)?)?/g, ':#')
    .replace(/\(\d+(?:,\s*\d+)*\)/g, '(#)')
    .replace(/\b(lines?|columns?|col)\s+\d+/gi, '$1 #')
    .replace(/^\s*\d+\s*(?=[|│])/gm, '');
  const lines = [...new Set(text.split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean))].sort();
  return createHash('sha1').update(`${exitCode}\n${lines.join('\n')}`).digest('hex');
}
