/**
 * Pure helpers over To-do items, with the same rules as the engine (engine/unify/todo.ts, which imports node:crypto
 * and so cannot be loaded here): ticking an item ticks everything under it, and a parent is done exactly when all
 * its children are. Used by state.ts, dev/mockTodo.ts and the phone's offline queue (companion/bridge/offlineCore.ts).
 */
import type { TodoBoard, TodoItem, TodoSection } from '@engine/sidebar/view';

export type TodoChange =
  | { type: 'todoTick'; project: string; sectionId: string; itemId: string; done: boolean }
  | { type: 'todoAdd'; project: string; text: string; itemId?: string }
  | { type: 'todoRemove'; project: string; sectionId: string; itemId?: string }
  | { type: 'todoClearDone'; project: string }
  | { type: 'todoReport'; project: string; sectionId: string; itemId: string; note: string; images?: { name: string; mimeType: string; data: string }[] };

function settle(item: TodoItem): TodoItem {
  if (!item.children.length) return item;
  return { ...item, done: item.children.every(child => child.done) };
}

function setAll(item: TodoItem, done: boolean): TodoItem {
  return {
    ...item,
    done,
    children: item.children.map(child => setAll(child, done)),
  };
}

export function tickItem(items: TodoItem[], itemId: string, done: boolean): TodoItem[] {
  return items.map(item => {
    if (item.id === itemId) return setAll(item, done);
    return settle({ ...item, children: tickItem(item.children, itemId, done) });
  });
}

/** Without the item; a parent whose last child was removed goes too. */
export function removeItem(items: TodoItem[], itemId: string): TodoItem[] {
  const result: TodoItem[] = [];
  for (const item of items) {
    if (item.id === itemId) continue;
    const children = removeItem(item.children, itemId);
    if (item.children.length && !children.length) continue;
    result.push(settle({ ...item, children }));
  }
  return result;
}

/** Only what is still open, at every depth. */
export function openItems(items: TodoItem[]): TodoItem[] {
  return items
    .filter(item => !item.done)
    .map(item => ({ ...item, children: openItems(item.children) }));
}

/** How many ticks are left: items without children count, their parents do not. */
export function countOpen(items: TodoItem[]): number {
  let total = 0;
  for (const item of items) {
    if (item.children.length) total += countOpen(item.children);
    else if (!item.done) total += 1;
  }
  return total;
}

export function containsItem(item: TodoItem, itemId: string): boolean {
  return item.id === itemId || item.children.some(child => containsItem(child, itemId));
}

/** Some, but not all, of what is under this item is ticked. */
export function partlyDone(item: TodoItem): boolean {
  return !item.done && item.children.some(child => child.done || partlyDone(child));
}

/** The engine stores resolved paths; the app may hold the same folder with other slashes or casing. */
export function projectKey(project: string): string {
  const path = project.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[a-z]:/i.test(path) ? path.toLowerCase() : path;
}

export function findItem(items: TodoItem[], itemId: string): TodoItem | undefined {
  for (const item of items) {
    const found = item.id === itemId ? item : findItem(item.children, itemId);
    if (found) return found;
  }
  return undefined;
}

/** One project's sections with a change applied. Applying a change the engine already made leaves them as they are. */
export function applyTodoChange(sections: TodoSection[], change: TodoChange): TodoSection[] {
  if (change.type === 'todoClearDone') {
    return sections
      .map(section => ({ ...section, items: openItems(section.items) }))
      .filter(section => section.items.length);
  }
  if (change.type === 'todoAdd') {
    const id = change.itemId;
    if (!id || sections.some(section => findItem(section.items, id))) return sections;
    const item: TodoItem = { id, text: change.text, done: false, children: [] };
    if (!sections.some(section => section.id === 'user')) {
      return [...sections, { id: 'user', title: 'Your own', updatedAt: 0, items: [item] }];
    }
    return sections.map(section => (section.id === 'user' ? { ...section, items: [...section.items, item] } : section));
  }
  return sections
    .map(section => {
      if (section.id !== change.sectionId) return section;
      if (change.type === 'todoRemove') {
        return { ...section, items: change.itemId ? removeItem(section.items, change.itemId) : [] };
      }
      return { ...section, items: tickItem(section.items, change.itemId, change.type === 'todoTick' && change.done) };
    })
    .filter(section => section.items.length);
}

export function applyTodoChanges(boards: TodoBoard[], changes: readonly TodoChange[]): TodoBoard[] {
  let result = boards;
  for (const change of changes) {
    const key = projectKey(change.project);
    if (!result.some(board => projectKey(board.project) === key)) {
      if (change.type !== 'todoAdd') continue;
      result = [...result, { project: change.project, sections: [] }];
    }
    result = result.map(board => (
      projectKey(board.project) === key ? { ...board, sections: applyTodoChange(board.sections, change) } : board
    ));
  }
  return result;
}

/** Whether the engine's own boards already show a change. */
export function reflectsTodoChange(boards: TodoBoard[], change: TodoChange): boolean {
  const key = projectKey(change.project);
  const sections = boards.find(board => projectKey(board.project) === key)?.sections ?? [];
  if (change.type === 'todoClearDone') return sections.every(section => section.items.every(item => !item.done));
  if (change.type === 'todoAdd') return !change.itemId || sections.some(section => findItem(section.items, change.itemId!));
  const section = sections.find(candidate => candidate.id === change.sectionId);
  if (change.type === 'todoRemove') {
    return !section || (!!change.itemId && !findItem(section.items, change.itemId));
  }
  const item = section && findItem(section.items, change.itemId);
  return !item || item.done === (change.type === 'todoTick' && change.done);
}
