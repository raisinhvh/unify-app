/**
 * "@" mentions as plain text: @Golem, @models/golem.glb, or @"my pictures/golem icon.png" when there are spaces.
 * Agents read them as they are; this only finds them (to colour them) and writes them (when one is picked).
 */

export interface MentionQuery {
  /** Index of the "@" in the text. */
  start: number;
  /** What follows it, up to the caret. */
  query: string;
}

export interface TextPart {
  text: string;
  mention: boolean;
}

/** The mention being typed at the caret: an "@" at the start of a word, or an open @"quoted one. */
export function mentionQuery(text: string, caret: number): MentionQuery | undefined {
  const match = /(^|[\s(])@(?:"([^"\n]*)|([^\s@"]*))$/.exec(text.slice(0, caret));
  if (!match) return undefined;
  return {
    start: match.index + match[1].length,
    query: match[2] ?? match[3] ?? '',
  };
}

export function mentionText(target: string): string {
  return /\s/.test(target) ? `@"${target}"` : `@${target}`;
}

/** Splits text into mentions and the words between them. Punctuation after a mention is not part of it. */
export function splitMentions(text: string): TextPart[] {
  const parts: TextPart[] = [];
  const pattern = /(^|[\s(])(@"[^"\n]+"|@[^\s@",;:!?()]*[^\s@",;:!?().])/g;
  let end = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const start = match.index + match[1].length;
    if (start > end) parts.push({ text: text.slice(end, start), mention: false });
    end = start + match[2].length;
    parts.push({ text: match[2], mention: true });
  }
  if (end < text.length) parts.push({ text: text.slice(end), mention: false });
  return parts;
}
