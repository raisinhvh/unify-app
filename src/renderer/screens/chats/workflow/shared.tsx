/**
 * Shared pieces of the workflow run card: the state glyphs, the running spinner, a one-second clock, time and
 * number formatting, springy number text and copy-to-clipboard.
 */
import { createMemo, createSignal, onCleanup, Show, type Accessor, type JSX } from 'solid-js';
import type { WorkflowItemState } from '@engine/workflows/types';
import { Loader, actionLoader } from '../../../components';
import { createSpring } from '../../../motion';

/* Clock: one interval shared by every card that needs it, running only while something listens. */

const [clockNow, setClockNow] = createSignal(Date.now());
let clockListeners = 0;
let clockTimer: number | undefined;

/** The current time, updated every second while the calling component is mounted. */
export function useNow(): Accessor<number> {
  clockListeners += 1;
  if (clockTimer === undefined) {
    setClockNow(Date.now());
    clockTimer = window.setInterval(() => setClockNow(Date.now()), 1000);
  }
  onCleanup(() => {
    clockListeners -= 1;
    if (clockListeners === 0 && clockTimer !== undefined) {
      window.clearInterval(clockTimer);
      clockTimer = undefined;
    }
  });
  return clockNow;
}

/** 0:42, 14:32, 1:02:05. */
export function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const paddedSeconds = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${paddedSeconds}`;
  }
  return `${minutes}:${paddedSeconds}`;
}

/** 11.8 MB, 3 KB. */
export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined) {
    return '';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : value >= 10 ? 1 : 1;
  const text = value.toFixed(digits).replace(/\.0$/, '');
  return `${text} ${units[unit]}`;
}

/** The last path segment (both separators). */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** Keeps the start and the end of long paths and URLs: "C:\Users\…\renders\sword.png". */
export function middleTruncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const keep = maxChars - 1;
  const head = Math.ceil(keep * 0.45);
  const tail = keep - head;
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}

/** Looks like a path or a URL, so it truncates in the middle. */
export function isPathLike(text: string): boolean {
  return /^([a-z]+:\/\/|[a-z]:[\\/]|[\\/~.])/i.test(text) || /[\\/]/.test(text);
}

export function copyText(text: string): void {
  void navigator.clipboard?.writeText(text).catch(() => undefined);
}

/* Springy number text: "38 / 120", "11.8 MB", "-12%". The first number in the string eases to its new value. */

const numberPattern = /-?\d[\d,]*(?:\.\d+)?/;

export function SpringNumber(props: { text: string }): JSX.Element {
  const parsed = createMemo(() => {
    const match = numberPattern.exec(props.text);
    if (!match) {
      return undefined;
    }
    const raw = match[0];
    const decimals = raw.includes('.') ? raw.split('.')[1].length : 0;
    return {
      before: props.text.slice(0, match.index),
      after: props.text.slice(match.index + raw.length),
      value: Number(raw.replace(/,/g, '')),
      decimals,
      grouped: raw.includes(','),
    };
  });
  const value = createSpring(() => parsed()?.value ?? 0, 'panel', { precision: 0.001 });
  const formatted = () => {
    const current = parsed();
    if (!current) {
      return props.text;
    }
    const number = current.grouped
      ? value().toLocaleString('en-US', { minimumFractionDigits: current.decimals, maximumFractionDigits: current.decimals })
      : value().toFixed(current.decimals);
    return `${current.before}${number}${current.after}`;
  };
  return <>{formatted()}</>;
}

/* Glyphs (12 px, stroke 1.2, currentColor), drawn to match the Figma element kit. */

export function Spinner(props: { size?: number }): JSX.Element {
  return (
    <span class="wf-spinner" aria-hidden="true">
      <Loader id={actionLoader.other} size={props.size ?? 12} />
    </span>
  );
}

const glyphPaths: Record<'check' | 'cross' | 'circle' | 'dash' | 'slash' | 'warning' | 'info' | 'clock', string> = {
  check: '<path d="M2.5 6.2L5 8.6L9.5 3.6" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>',
  cross: '<path d="M3 3L9 9M9 3L3 9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>',
  circle: '<circle cx="6" cy="6" r="4" stroke="currentColor" stroke-width="1.2"/>',
  dash: '<path d="M3 6H9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>',
  slash: '<circle cx="6" cy="6" r="4.4" stroke="currentColor" stroke-width="1.2"/><path d="M3 9L9 3" stroke="currentColor" stroke-width="1.2"/>',
  warning: '<path d="M6 1.8L10.8 10.2H1.2L6 1.8Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M6 5V7" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><circle cx="6" cy="8.6" r="0.6" fill="currentColor"/>',
  info: '<circle cx="6" cy="6" r="4.6" stroke="currentColor" stroke-width="1.2"/><path d="M6 5.4V8.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><circle cx="6" cy="3.7" r="0.6" fill="currentColor"/>',
  clock: '<circle cx="6" cy="6" r="4.6" stroke="currentColor" stroke-width="1.2"/><circle cx="6" cy="6" r="1.6" fill="currentColor"/>',
};

export type GlyphName = keyof typeof glyphPaths;

export function Glyph(props: { name: GlyphName; class?: string }): JSX.Element {
  return (
    <svg
      class={props.class ? `wf-glyph ${props.class}` : 'wf-glyph'}
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
      innerHTML={glyphPaths[props.name]}
    />
  );
}

const stateGlyphs: Record<Exclude<WorkflowItemState, 'active'>, GlyphName> = {
  pending: 'circle',
  done: 'check',
  failed: 'cross',
  skipped: 'dash',
  cancelled: 'slash',
};

/** The glyph for a step, item, segment or table status: a spinner while active. */
export function StateGlyph(props: { state: WorkflowItemState }): JSX.Element {
  return (
    <Show when={props.state !== 'active'} fallback={<Spinner />}>
      <Glyph name={stateGlyphs[props.state as Exclude<WorkflowItemState, 'active'>] ?? 'circle'} />
    </Show>
  );
}

/** Deterministic 0..1 values from a string (the pseudo-waveform of an audio file). */
export function seededValues(seed: string, count: number): number[] {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const values: number[] = [];
  let state = hash >>> 0 || 1;
  for (let index = 0; index < count; index += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const random = ((state >>> 0) % 1000) / 1000;
    const envelope = 0.55 + 0.45 * Math.sin((index / count) * Math.PI * 3 + (hash % 7));
    values.push(Math.max(0.12, Math.min(1, random * 0.6 + envelope * 0.5)));
  }
  return values;
}
