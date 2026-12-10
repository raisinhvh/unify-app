/** When a chat can run again after a usage limit, for `/resetresume`. */
import type { AccountUsage } from '../accounts/usageTypes';

/** Waits this long past the reported reset so the provider has really reopened the window. */
export const RESET_MARGIN_MS = 60_000;

/** Prompt sent when `/resetresume` is given no text of its own. */
export const RESET_RESUME_PROMPT = 'Your usage limit has reset. Continue where you left off.';

export interface ResetCandidate {
  label: string;
  usage?: AccountUsage;
}

export type ResetTime = { dueAt: number; label: string } | { error: string };

/** A metric at or above this is treated as used up. */
const FULL_PERCENT = 99.5;

/**
 * The earliest moment one of the chat's accounts is usable again: an account whose limits are all under
 * the cap is usable now, otherwise it reopens when the last of its used-up windows resets.
 * Fails when no account is limited, or when a limited account does not report when it resets.
 */
export function limitResetTime(candidates: ResetCandidate[], now: number): ResetTime {
  let best: { dueAt: number; label: string } | undefined;
  let unknown = false;
  let anyLimited = false;
  for (const candidate of candidates) {
    const metrics = candidate.usage?.status === 'ready' ? candidate.usage.metrics : undefined;
    if (!metrics?.length) { unknown = true; continue; }
    const full = metrics.filter(metric => (metric.usedPercent ?? 0) >= FULL_PERCENT);
    if (!full.length) return { error: `${candidate.label} is not at its usage limit, so this chat can run now.` };
    anyLimited = true;
    const resets = full.map(metric => metric.resetsAt);
    if (resets.some(value => value === undefined || !Number.isFinite(value))) { unknown = true; continue; }
    const dueAt = Math.max(now, ...(resets as number[])) + RESET_MARGIN_MS;
    if (!best || dueAt < best.dueAt) best = { dueAt, label: candidate.label };
  }
  if (best) return best;
  if (anyLimited || unknown) return { error: "Could not tell when this chat's account resets: its provider does not report a reset time. Use /schedule instead." };
  return { error: 'This chat has no account to wait for.' };
}
