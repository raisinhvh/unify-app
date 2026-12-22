/** The To-do board: stores every project's sections and applies the agents' and the user's changes. */
import type { Host as ExtensionHost } from '../extension';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { DelegateResult } from '../delegate/host';
import type { SidebarWebviewMessage, TodoBoard, TodoSection } from '../sidebar/view';
import { countOpen, currentSections, mergeTodoItems, openTodos, OWN_SECTION, parseTodoItems, removeTodo, tickTodo, todoMarkdown, todoPath } from '../unify/todo';
import type { Chat } from './types';

const TODO_KEY = 'unify.todoBoards';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const samePath = (a: string, b: string): boolean => {
  const [left, right] = [resolve(a), resolve(b)];
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
};

export function todoBoards(this: ExtensionHost): TodoBoard[] {
  return this.context.globalState.get<TodoBoard[]>(TODO_KEY, [])
    .map(board => ({ ...board, sections: currentSections(board.sections) }))
    .filter(board => board.sections.length);
}

export function postTodos(this: ExtensionHost): void {
  this.sidebar.postMessage({ type: 'todoState', boards: this.todoBoards() });
}

async function changeSections(this: ExtensionHost, project: string, change: (sections: TodoSection[]) => TodoSection[]): Promise<void> {
  const boards = this.todoBoards();
  const board = boards.find(item => samePath(item.project, project)) ?? { project: resolve(project), sections: [] };
  const next: TodoBoard = { ...board, sections: change(board.sections).filter(section => section.items.length) };
  const updated = this.context.globalState.update(TODO_KEY, [...boards.filter(item => item !== board), next]);
  this.postTodos();
  await updated;
}

/** An agent's update_todo call; its chat owns exactly one section. */
export async function updateTodo(this: ExtensionHost, chat: Chat, args: Record<string, unknown>): Promise<DelegateResult> {
  if (typeof args.items !== 'string') return { text: '"items" must be a markdown list.', isError: true };
  if (chat.record.noFolder) return { text: 'This chat has no project, so it has no To-do board. Tell the user in your reply instead.', isError: true };
  const project = this.projectRoot(chat.record).uri.fsPath;
  const id = chat.record.id;
  const before = this.todoBoards().find(board => samePath(board.project, project))?.sections.find(section => section.id === id);
  const recheck = Array.isArray(args.recheck) ? args.recheck.filter((item): item is string => typeof item === 'string') : [];
  let section: TodoSection;
  try {
    const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 80) : before?.title ?? chat.record.name;
    section = { id, title, updatedAt: Date.now(), items: mergeTodoItems(before?.items ?? [], parseTodoItems(args.items), recheck) };
  } catch (error) {
    return { text: error instanceof Error ? error.message : String(error), isError: true };
  }
  await changeSections.call(this, project, sections => [section, ...sections.filter(item => item.id !== id)]);
  const open = countOpen(section.items);
  // The note is the way in from the chat: the renderer opens the board when it is clicked. One per turn.
  if (open) this.sidebar.postMessage({ type: 'noteMessage', sessionId: id, entryId: `todo:${chat.turnEntryId}`, icon: 'checklist', text: `${open} ${open === 1 ? 'thing' : 'things'} for you to check` });
  return { text: section.items.length ? `On the board now (${open} open):\n${todoMarkdown(section.items)}` : 'Nothing is left on the board for this chat.' };
}

export async function handleTodo(this: ExtensionHost, message: Extract<SidebarWebviewMessage, { type: 'todoTick' | 'todoAdd' | 'todoRemove' | 'todoClearDone' | 'todoReport' }>): Promise<void> {
  if (typeof message.project !== 'string' || !message.project) return;
  const edit = (sectionId: string, change: (section: TodoSection) => TodoSection): Promise<void> =>
    changeSections.call(this, message.project, sections => sections.map(section => section.id === sectionId ? change(section) : section));
  if (message.type === 'todoTick') {
    await edit(message.sectionId, section => ({ ...section, updatedAt: Date.now(), items: tickTodo(section.items, message.itemId, message.done === true) }));
  } else if (message.type === 'todoRemove') {
    const { itemId } = message;
    await edit(message.sectionId, section => ({ ...section, items: itemId ? removeTodo(section.items, itemId) : [] }));
  } else if (message.type === 'todoClearDone') {
    await changeSections.call(this, message.project, sections => sections.map(section => ({ ...section, items: openTodos(section.items) })));
  } else if (message.type === 'todoReport') {
    await reportTodo.call(this, message);
  } else {
    const text = String(message.text || '').trim().slice(0, 400);
    if (!text) return;
    // A phone names the item itself, so that what it did to it while offline still applies.
    const id = typeof message.itemId === 'string' && UUID.test(message.itemId) ? message.itemId : randomUUID();
    if (this.todoBoards().some(board => board.sections.some(section => todoPath(section.items, id)))) return;
    const item = { id, text, done: false, children: [] };
    await changeSections.call(this, message.project, sections => {
      const own = sections.find(section => section.id === OWN_SECTION);
      if (own) return sections.map(section => section === own ? { ...own, updatedAt: Date.now(), items: [...own.items, item] } : section);
      return [{ id: OWN_SECTION, title: 'Your own', updatedAt: Date.now(), items: [item] }, ...sections];
    });
  }
}

/** The user says a checked item does not work: untick it and have its chat's agent fix it. */
async function reportTodo(this: ExtensionHost, message: Extract<SidebarWebviewMessage, { type: 'todoReport' }>): Promise<void> {
  const { project, sectionId, itemId } = message;
  if (typeof sectionId !== 'string' || sectionId === OWN_SECTION || typeof itemId !== 'string') return;
  const section = this.todoBoards().find(board => samePath(board.project, project))?.sections.find(item => item.id === sectionId);
  const reported = section && todoPath(tickTodo(section.items, itemId, false), itemId);
  const note = typeof message.note === 'string' ? message.note.trim().slice(0, 4000) : '';
  const images = Array.isArray(message.images) && message.images.length ? message.images : undefined;
  if (reported) {
    await changeSections.call(this, project, sections => sections.map(item => item.id === sectionId ? { ...item, updatedAt: Date.now(), items: tickTodo(item.items, itemId, false) } : item));
  }
  if (this.deletedSessions.has(sectionId) || !this.sessions().some(item => item.id === sectionId)) {
    this.sidebar.postMessage({ type: 'error', message: 'The chat that added this To-do item was deleted, so no agent can fix it.' });
    return;
  }
  // Cleared or rewritten meanwhile: what the user wrote is still worth passing on.
  if (!reported && !note && !images) return;
  const prompt = [
    reported ? `I checked this item on the To-do board and it does not work:\n\n${todoMarkdown([reported])}` : 'Something I checked from your To-do list does not work. The item is no longer on the board.',
    note && `What I saw: ${note}`,
    `Find the cause and fix it, then put it back on the To-do board with update_todo so I can check it again.${reported ? ' It is unticked now: keep it in `items` with the same text and nesting, along with everything else still open (`recheck` is only for items that are still ticked).' : ''}`,
  ].filter(Boolean).join('\n\n');
  await this.sendPrompt(prompt, images, undefined, undefined, 'queue', { chatId: sectionId });
}
