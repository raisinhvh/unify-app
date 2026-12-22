/**
 * <InlineText text={item().text} />
 * One line of agent text with `code` and **bold** rendered as elements (never as HTML); everything else stays as
 * written. chats/markdown.ts renders whole blocks to HTML, which is more than a to-do item needs.
 */
import type { JSX } from 'solid-js';

const marks = /(`+)(.+?)\1|\*\*(.+?)\*\*/g;

function renderInline(text: string): JSX.Element[] {
  const parts: JSX.Element[] = [];
  let end = 0;
  for (const match of text.matchAll(marks)) {
    if (match.index > end) parts.push(text.slice(end, match.index));
    if (match[2] !== undefined) parts.push(<code class="todo-code">{match[2].trim()}</code>);
    else parts.push(<strong class="todo-strong">{renderInline(match[3])}</strong>);
    end = match.index + match[0].length;
  }
  if (end < text.length) parts.push(text.slice(end));
  return parts;
}

export function InlineText(props: { text: string }): JSX.Element {
  return <>{renderInline(props.text)}</>;
}
