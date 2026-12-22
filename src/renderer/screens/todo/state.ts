/**
 * The To-do boards as the engine last sent them (`todoState`, every project), shared by the To-do pane and the
 * phone's Inbox.
 *
 *   sectionsFor(project)       a project's sections, or undefined until the first `todoState`
 *   openSections / doneItems   the pane's two halves: what is listed, and what has moved to the Done group
 *   openCountFor(project)      how many ticks are left
 *   tickTodo / addTodo / removeTodo / removeSection / clearDone    post the change
 *   reportTodo / reportOf      "Not working": tells the chat that made the item, until a later board update
 *   setHeldTodoChanges         the phone's changes still waiting for the PC, kept applied over its boards
 *   openTodoBoard(project)     shows the To-do pane (on the phone: the Inbox tab, see setTodoOpener)
 *
 * Changes show at once: each one is replayed over the last `todoState` until the engine has answered it (or for
 * `pendingMs`, so a change that got lost reverts). An item that was just ticked keeps its place for `settleMs`
 * before it moves to Done, and every further tick restarts that beat, so rows do not shift under the pointer
 * while several are ticked in a row.
 */
import { createMemo, createRoot, createSignal } from 'solid-js';
import type { SidebarImage, TodoBoard, TodoItem, TodoSection } from '@engine/sidebar/view';
import { post } from '../../bridge';
import type { SidebarWebviewMessage } from '../../protocol';
import { navigate, route } from '../../router';
import { openPane } from '../../shell/layout';
import { onHostMessage } from '../../store';
import {
  applyTodoChange,
  applyTodoChanges,
  containsItem,
  countOpen,
  findItem,
  projectKey,
  type TodoChange,
} from './items';

/** The section holding what the user typed in. */
export const ownSectionId = 'user';

const pendingMs = 5000;
const settleMs = 900;

interface PendingChange {
  project: string;
  apply: (sections: TodoSection[]) => TodoSection[];
  expiry: number;
}

export interface DoneItem {
  sectionId: string;
  item: TodoItem;
}

interface Report {
  project: string;
  sectionId: string;
  title: string;
  /** The section's `updatedAt` once the engine had answered; a different one is "the next board update". */
  answered?: number;
}

const { received, setReceived, pending, setPending, held, setHeld, reports, setReports, settling, setSettling, boards } = createRoot(() => {
  const [received, setReceived] = createSignal<TodoBoard[]>();
  const [pending, setPending] = createSignal<PendingChange[]>([]);
  const [held, setHeld] = createSignal<{ changes: readonly TodoChange[]; offline: boolean }>({ changes: [], offline: false });
  const [reports, setReports] = createSignal<ReadonlyMap<string, Report>>(new Map());
  const [settling, setSettling] = createSignal<ReadonlySet<string>>(new Set());
  const boards = createMemo(() => {
    const current = received();
    if (!current && !held().changes.length) return undefined;
    const result = new Map<string, TodoBoard>();
    for (const board of applyTodoChanges(current ?? [], held().changes)) result.set(projectKey(board.project), board);
    for (const change of pending()) {
      const board = result.get(change.project);
      if (board) result.set(change.project, { ...board, sections: change.apply(board.sections) });
    }
    return result;
  });
  return { received, setReceived, pending, setPending, held, setHeld, reports, setReports, settling, setSettling, boards };
});

/** The phone's queued changes. Unlike a posted change they stay until the caller drops them. */
export function setHeldTodoChanges(changes: readonly TodoChange[], offline: boolean): void {
  setHeld({ changes, offline });
}

const isHeldReport = (itemId: string) => held().changes.some(change => change.type === 'todoReport' && change.itemId === itemId);

/** A report mark stays through the engine's answer (the untick) and goes with the section's next change. */
function ageReports(next: TodoBoard[]): void {
  if (!reports().size) return;
  const result = new Map(reports());
  for (const [itemId, report] of reports()) {
    if (isHeldReport(itemId)) continue;
    const section = next
      .find(board => projectKey(board.project) === report.project)?.sections
      .find(candidate => candidate.id === report.sectionId);
    const item = section && findItem(section.items, itemId);
    if (!section || !item || item.done) result.delete(itemId);
    else if (report.answered === undefined) result.set(itemId, { ...report, answered: section.updatedAt });
    else if (section.updatedAt !== report.answered) result.delete(itemId);
  }
  setReports(result);
}

/** Takes the engine's boards; each `todoState` answers the oldest change still waiting. */
export function receiveBoards(next: TodoBoard[]): void {
  const [answered, ...rest] = pending();
  if (answered) {
    window.clearTimeout(answered.expiry);
    setPending(rest);
  }
  setReceived(next);
  ageReports(next);
}

onHostMessage(message => {
  if (message.type === 'todoState') receiveBoards(message.boards);
});

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

/** All boards with something on them, as last sent, with the user's latest changes applied. */
export function allBoards(): TodoBoard[] {
  return [...(boards()?.values() ?? [])];
}

export function sectionsFor(project: string): TodoSection[] | undefined {
  const current = boards();
  return current && (current.get(projectKey(project))?.sections ?? []);
}

export function openCountFor(project: string): number {
  let total = 0;
  for (const section of sectionsFor(project) ?? []) total += countOpen(section.items);
  return total;
}

/** Finished items leave the list once their beat is over; an open parent keeps its ticked children. */
function isListed(item: TodoItem): boolean {
  return !item.done || settling().has(item.id);
}

/** The sections that still list something, the user's own first (right under the "Add an item" field). */
export function openSections(project: string): TodoSection[] {
  const listed = (sectionsFor(project) ?? [])
    .map(section => ({ ...section, items: section.items.filter(isListed) }))
    .filter(section => section.items.length);
  return [
    ...listed.filter(section => section.id === ownSectionId),
    ...listed.filter(section => section.id !== ownSectionId),
  ];
}

export function doneItems(project: string): DoneItem[] {
  return (sectionsFor(project) ?? []).flatMap(section => section.items
    .filter(item => !isListed(item))
    .map(item => ({ sectionId: section.id, item })));
}

// ---------------------------------------------------------------------------------------------
// Changing
// ---------------------------------------------------------------------------------------------

/** Shows the change now and posts it. protocol.ts widens `project` for newSession, hence the cast. */
function change(message: TodoChange): void {
  const entry: PendingChange = {
    project: projectKey(message.project),
    apply: sections => applyTodoChange(sections, message),
    expiry: window.setTimeout(() => setPending(list => list.filter(item => item !== entry)), pendingMs),
  };
  setPending(list => [...list, entry]);
  post(message as unknown as SidebarWebviewMessage);
}

let settleTimer: number | undefined;

/** Keeps the top-level item in its place for a beat after the tick that finished it. */
function holdInPlace(project: string, sectionId: string, itemId: string): void {
  const section = sectionsFor(project)?.find(candidate => candidate.id === sectionId);
  const top = section?.items.find(item => containsItem(item, itemId));
  if (top && !top.done) setSettling(current => new Set(current).add(top.id));
  window.clearTimeout(settleTimer);
  settleTimer = window.setTimeout(() => setSettling(new Set<string>()), settleMs);
}

export function tickTodo(project: string, sectionId: string, itemId: string, done: boolean): void {
  holdInPlace(project, sectionId, itemId);
  change({ type: 'todoTick', project, sectionId, itemId, done });
}

function newItemId(): string {
  // Plain http (a dev server opened from another device) has no randomUUID.
  return crypto.randomUUID?.() ?? '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, digit => (
    (Number(digit) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(digit) / 4)))).toString(16)
  ));
}

export function addTodo(project: string, text: string): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  change({ type: 'todoAdd', project, text: trimmed, itemId: newItemId() });
}

export function removeTodo(project: string, sectionId: string, itemId: string): void {
  change({ type: 'todoRemove', project, sectionId, itemId });
}

export function removeSection(project: string, sectionId: string): void {
  change({ type: 'todoRemove', project, sectionId });
}

export function clearDone(project: string): void {
  change({ type: 'todoClearDone', project });
}

/** `title` is the chat that made the item, named in the "Reported" line. */
export function reportTodo(project: string, sectionId: string, itemId: string, title: string, note: string, images: SidebarImage[]): void {
  setReports(current => new Map(current).set(itemId, { project: projectKey(project), sectionId, title }));
  change({ type: 'todoReport', project, sectionId, itemId, note: note.trim(), ...(images.length ? { images } : {}) });
}

/** The line under a reported item, or undefined. */
export function reportOf(itemId: string): string | undefined {
  const waiting = isHeldReport(itemId);
  const report = reports().get(itemId);
  if (waiting && held().offline) return 'Reported, waiting for your PC';
  if (!report && !waiting) return undefined;
  return report ? `Reported, ${report.title} is on it` : 'Reported';
}

// ---------------------------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------------------------

let opener = (project: string | undefined): void => {
  if (route() !== 'chats') navigate('chats');
  openPane('todo', { cwd: project });
};

/** The phone has no panes: its Inbox replaces what opening the board does. */
export function setTodoOpener(open: (project: string | undefined) => void): void {
  opener = open;
}

export function openTodoBoard(project: string | undefined): void {
  opener(project);
}
