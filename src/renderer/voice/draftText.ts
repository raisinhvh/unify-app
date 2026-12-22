/** Pure text math for dictation: where a phrase sits in a text box and how other edits move it. */
import type { VoiceAction, VoicePart } from '../../engine/voice/dictation';

/** Characters [start, end) of the text box. */
export interface TextRange {
  start: number;
  end: number;
}

export interface TextEdit extends TextRange {
  /** Length of what replaced the range. */
  inserted: number;
}

/** The one replaced stretch between two versions of a text, or undefined when they are equal. */
export function editBetween(before: string, after: string): TextEdit | undefined {
  if (before === after) return undefined;
  const shorter = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < shorter && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (suffix < shorter - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  return { start: prefix, end: before.length - suffix, inserted: after.length - suffix - prefix };
}

/** `range` after `edit`: moved when the edit was before it, undefined when the edit changed it. */
export function moveRange(range: TextRange, edit: TextEdit): TextRange | undefined {
  if (edit.end <= range.start) {
    const shift = edit.inserted - (edit.end - edit.start);
    return { start: range.start + shift, end: range.end + shift };
  }
  return edit.start >= range.end ? range : undefined;
}

/** `text` with the spaces it needs between its neighbours. */
export function spaced(text: string, before: string, after: string): string {
  if (!text) return '';
  const lead = before && !/[\s([{"'‘“/@#-]$/.test(before) && !/^[\s.,!?;:)\]}]/.test(text) ? ' ' : '';
  const trail = /^[\p{L}\p{N}]/u.test(after) && !/\s$/.test(text) ? ' ' : '';
  return lead + text + trail;
}

/** Joins text and new lines, so a phrase becomes stretches of text with editing commands between them. */
export function joinParts(parts: readonly VoicePart[]): ({ text: string } | { action: Exclude<VoiceAction, 'newLine'> })[] {
  const joined: ({ text: string } | { action: Exclude<VoiceAction, 'newLine'> })[] = [];
  let text = '';
  for (const part of parts) {
    if ('text' in part) text += text && !text.endsWith('\n') ? ` ${part.text}` : part.text;
    else if (part.action === 'newLine') text += '\n';
    else {
      if (text) joined.push({ text });
      text = '';
      joined.push({ action: part.action });
    }
  }
  if (text) joined.push({ text });
  return joined;
}
