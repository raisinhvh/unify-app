/**
 * Checks data adapter: the only place the Checks screen talks to the engine (types in @engine/checks/types).
 *
 *   checkList                                   → checkState (also pushed after every change and run)
 *   checkRuns                                   → checkRunList
 *   saveCheck                                   → checkSaved
 *   removeCheck                                 → checkRemoved
 *   setCheckEnabled, approveCheck, resumeCheck,
 *   unskipCheck, runCheck, cancelCheck          (no reply: a new checkState follows, or a checkError)
 *
 * In vite dev the mock bridge (dev/mockBridge.ts → dev/mockChecks.ts) answers the same messages.
 */
import { createSignal } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import type { CheckDefinition, CheckReply, CheckRequest, CheckRunRecord, CheckScope, CheckSummary } from '@engine/checks/types';
import { bridge, post } from '../../bridge';
import { readPersisted, writePersisted } from '../../persist';
import type { SidebarProject, SidebarWebviewMessage } from '../../protocol';
import { onHostMessage, setEngineError } from '../../store';

// Keyed by id, so a pushed state updates rows in place instead of rebuilding them.
const [checks, setChecks] = createStore<{ items: CheckSummary[] }>({ items: [] });
const [checkProject, setCheckProject] = createSignal<string | undefined>();
/** False until the first checkState arrives, so the screen can tell "loading" from "empty". */
const [checksLoaded, setChecksLoaded] = createSignal(false);
const [checksRevision, setChecksRevision] = createSignal(0);
const [pickedProject, setPickedProject] = createSignal<SidebarProject | undefined>(
  readPersisted<SidebarProject | undefined>('checks.project', undefined),
);

export { checkProject, checksLoaded, checksRevision, pickedProject };
export const checkItems = (): CheckSummary[] => checks.items;

function send(body: CheckRequest): void {
  const project = pickedProject()?.path;
  post((project ? { ...body, project } : body) as unknown as SidebarWebviewMessage);
}

const pending = new Map<string, (reply: CheckReply) => void>();
let nextId = 0;

onHostMessage(raw => {
  const message = raw as unknown as CheckReply;
  if (message.type === 'checkState') {
    setChecks('items', reconcile(message.items, { key: 'id' }));
    setCheckProject(message.project);
    setChecksLoaded(true);
    setChecksRevision(revision => revision + 1);
    return;
  }
  if ('requestId' in message && message.requestId && pending.has(message.requestId)) {
    pending.get(message.requestId)!(message);
    pending.delete(message.requestId);
    return;
  }
  // A fire-and-forget action (run, allow, switch...) was refused.
  if (message.type === 'checkError' && !message.requestId) setEngineError(message.message);
});

type WithoutId<T> = T extends unknown ? Omit<T, 'requestId'> : never;

function request(body: WithoutId<Extract<CheckRequest, { requestId: string }>>, timeout = 8000): Promise<CheckReply | undefined> {
  const requestId = `checks:${Date.now()}:${nextId++}`;
  return new Promise(resolve => {
    const timer = window.setTimeout(() => {
      pending.delete(requestId);
      resolve(undefined);
    }, timeout);
    pending.set(requestId, reply => {
      window.clearTimeout(timer);
      resolve(reply);
    });
    send({ ...body, requestId } as CheckRequest);
  });
}

function failure(reply: CheckReply | undefined): Error {
  return new Error(reply?.type === 'checkError' ? reply.message : 'Unify did not answer. Try again.');
}

export function refreshChecks(): void {
  send({ type: 'checkList' });
}

export function setChecksProject(project: SidebarProject | undefined): void {
  setPickedProject(project);
  writePersisted('checks.project', project);
  refreshChecks();
}

export async function checkRuns(id: string): Promise<CheckRunRecord[]> {
  const reply = await request({ type: 'checkRuns', id });
  if (reply?.type === 'checkRunList') return reply.runs;
  throw failure(reply);
}

export async function saveCheck(scope: CheckScope, definition: CheckDefinition, id?: string): Promise<CheckSummary> {
  const reply = await request({ type: 'saveCheck', id, scope, definition });
  if (reply?.type !== 'checkSaved') throw failure(reply);
  // The engine pushes a fresh checkState too; add it now so it can be selected at once.
  const item = reply.item;
  if (!checks.items.some(entry => entry.id === item.id)) setChecks('items', checks.items.length, item);
  return item;
}

export async function removeCheck(id: string): Promise<void> {
  const reply = await request({ type: 'removeCheck', id });
  if (reply?.type !== 'checkRemoved') throw failure(reply);
  setChecks('items', items => items.filter(item => item.id !== id));
}

export const setCheckEnabled = (id: string, enabled: boolean): void => send({ type: 'setCheckEnabled', id, enabled });
export const approveCheck = (id: string): void => send({ type: 'approveCheck', id });
export const resumeCheck = (id: string): void => send({ type: 'resumeCheck', id });
export const unskipCheck = (id: string, chatId: string): void => send({ type: 'unskipCheck', id, chatId });
export const runCheck = (id: string): void => send({ type: 'runCheck', id });
export const cancelCheck = (id: string): void => send({ type: 'cancelCheck', id });

/** Shows the check's JSON file in the OS file manager, or opens it where that is not possible. */
export function showCheckFile(item: CheckSummary): void {
  const path = item.path.replace(/\\/g, '/');
  const slash = path.lastIndexOf('/');
  const reveal = bridge().revealItem;
  if (reveal) void reveal(path.slice(0, slash), path.slice(slash + 1));
  else bridge().openExternal(`file:///${path.replace(/^\/+/, '')}`);
}
