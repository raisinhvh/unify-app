/**
 * The To-do board: things the user has to check or do by hand, one section per chat, grouped by project.
 * Pure functions; host/todo.ts stores the boards and posts them.
 */
import { randomUUID } from 'node:crypto';
import type { TodoItem, TodoSection } from '../sidebar/view';

export const UPDATE_TODO = 'update_todo';
/** The section for items the user typed in themselves. */
export const OWN_SECTION = 'user';
/** Sections with everything ticked disappear after this long. */
const DONE_KEPT_MS = 7 * 24 * 60 * 60_000;
const MAX_ITEMS = 60;
const MAX_TEXT = 400;

export const TODO_TOOLS = [
  {
    name: UPDATE_TODO,
    description: "Put things only the user can check or do on their To-do board, where they tick them off. This chat has one section there; each call replaces its open items with `items`, so send the full list of what is still open. Items the user ticked stay ticked. Returns the section, so you can see what they have done. Empty `items` clears what is still open.",
    inputSchema: {
      type: 'object',
      properties: {
        items: { type: 'string', description: 'A markdown list, nested with indentation, e.g. "- Start a match and place two turrets\\n  - They no longer flicker where they overlap". Each item: what to do, then what they should see.' },
        title: { type: 'string', description: 'Section title, 2-5 words. Default: the chat\'s name.' },
        recheck: { type: 'array', items: { type: 'string' }, description: 'Exact text of ticked items that need checking again, because you changed them since.' },
      },
      required: ['items'],
    },
  },
] as const;

/** The system prompt's rule for when to use the board. */
export const TODO_INSTRUCTIONS = `To-do board: when a turn leaves something only the user can check or do (how it looks or feels in the real app, a playtest, a setting on a website, a decision that is not blocking you), put it there with ${UPDATE_TODO} before you end the turn, and keep your reply to a mention of it. Each item is one concrete action with the result to expect, in plain words, most important first, at most about 5. Never list work you did, things you already verified yourself, or anything for a question or trivial change; most turns add nothing. When the user reports an item is broken, fix it and name it in recheck. Drop items that no longer apply.`;

const plain = (text: string): string => text.toLowerCase().replace(/[*_`]/g, '').replace(/\s+/g, ' ').replace(/[\s.!:]+$/, '').trim();

/** Reads the list an agent wrote: bullets, numbers or checkboxes nested by indentation, with headings as parents. */
export function parseTodoItems(markdown: string): TodoItem[] {
  const top: TodoItem[] = [];
  const open: { indent: number; item: TodoItem }[] = [];
  let count = 0;
  for (const line of markdown.replace(/\t/g, '    ').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const heading = line.match(/^\s*#{1,6}\s+(.+)$/);
    const bullet = line.match(/^(\s*)(?:[-*+•]|\d+[.)])\s+(?:\[[ xX]?\]\s*)?(.+)$/);
    const indent = heading ? -1 : bullet ? bullet[1].length : line.length - line.trimStart().length;
    const text = (heading?.[1] ?? bullet?.[2] ?? line).trim();
    const last = open[open.length - 1];
    // A wrapped line belongs to the item above it.
    if (!heading && !bullet && last && last.indent >= 0 && indent > last.indent) {
      last.item.text = `${last.item.text} ${text}`.slice(0, MAX_TEXT);
      continue;
    }
    if (++count > MAX_ITEMS) throw new Error(`Too many items (at most ${MAX_ITEMS}). List only what the user has to check.`);
    while (open.length && open[open.length - 1].indent >= indent) open.pop();
    const item: TodoItem = { id: randomUUID(), text: text.slice(0, MAX_TEXT), done: false, children: [] };
    (open.length ? open[open.length - 1].item.children : top).push(item);
    open.push({ indent, item });
  }
  return top;
}

/** A parent is done exactly when all its children are. */
function settle(item: TodoItem): TodoItem {
  if (!item.children.length) return item;
  const children = item.children.map(settle);
  return { ...item, children, done: children.every(child => child.done) };
}

function setAll(item: TodoItem, done: boolean): TodoItem {
  return { ...item, done, children: item.children.map(child => setAll(child, done)) };
}

/** Items as the agent sent them, keeping ids and ticks of the ones already there, plus ticked items it left out. */
export function mergeTodoItems(before: TodoItem[], sent: TodoItem[], recheck: string[] = []): TodoItem[] {
  const again = new Set(recheck.map(plain));
  const merge = (old: TodoItem[], next: TodoItem[]): TodoItem[] => {
    const left = [...old];
    const merged = next.map(item => {
      const index = left.findIndex(candidate => plain(candidate.text) === plain(item.text));
      const match = index < 0 ? undefined : left.splice(index, 1)[0];
      const reopened = again.has(plain(item.text));
      const previous = match && reopened ? setAll(match, false) : match;
      const children = merge(previous?.children ?? [], item.children);
      return { id: match?.id ?? item.id, text: item.text, done: !children.length && !!previous?.done, children };
    });
    // Ticked work stays visible until the user clears it; open items the agent left out are gone.
    const ticked = left.flatMap(item => {
      if (again.has(plain(item.text))) return [setAll(item, false)];
      if (item.done) return [item];
      const children = item.children.filter(child => child.done);
      return children.length ? [{ ...item, children }] : [];
    });
    return [...merged, ...ticked].map(settle);
  };
  return merge(before, sent);
}

/** Ticks or unticks an item with everything under it; its parents follow. */
export function tickTodo(items: TodoItem[], itemId: string, done: boolean): TodoItem[] {
  return items.map(item => item.id === itemId ? setAll(item, done) : settle({ ...item, children: tickTodo(item.children, itemId, done) }));
}

export function removeTodo(items: TodoItem[], itemId: string): TodoItem[] {
  return items.filter(item => item.id !== itemId).flatMap(item => {
    const children = removeTodo(item.children, itemId);
    // A parent whose last child was removed has nothing left to say.
    return item.children.length && !children.length ? [] : [settle({ ...item, children })];
  });
}

/** The item under its parents, without their other children; undefined when it is not there. */
export function todoPath(items: TodoItem[], itemId: string): TodoItem | undefined {
  for (const item of items) {
    if (item.id === itemId) return item;
    const child = todoPath(item.children, itemId);
    if (child) return { ...item, children: [child] };
  }
  return undefined;
}

/** Leaves only what is still open. */
export function openTodos(items: TodoItem[]): TodoItem[] {
  return items.filter(item => !item.done).map(item => ({ ...item, children: openTodos(item.children) }));
}

/** How many ticks are left: items without children count, their parents do not. */
export function countOpen(items: TodoItem[]): number {
  return items.reduce((total, item) => total + (item.children.length ? countOpen(item.children) : item.done ? 0 : 1), 0);
}

export function currentSections(sections: TodoSection[], now = Date.now()): TodoSection[] {
  return sections.filter(section => section.items.length && (countOpen(section.items) > 0 || now - section.updatedAt < DONE_KEPT_MS));
}

export function todoMarkdown(items: TodoItem[], depth = 0): string {
  return items.map(item => `${'  '.repeat(depth)}- [${item.done ? 'x' : ' '}] ${item.text}${item.children.length ? `\n${todoMarkdown(item.children, depth + 1)}` : ''}`).join('\n');
}
