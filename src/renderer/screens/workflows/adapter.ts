/**
 * Workflows data adapter: the only place the Workflows screen talks to the engine
 * (docs/contracts/workflows.md › Workflows screen, types in @engine/workflows/types).
 *
 *   workflowList           → workflowState (also pushed by the engine when a workflows folder changes)
 *   readWorkflowFile       → workflowFileContent
 *   saveWorkflowFile       → workflowSaved
 *   createWorkflow         → workflowSaved
 *   removeWorkflow         → workflowRemoved
 *   workflowRuns           → workflowRunList
 *   askAgentToRunWorkflow  (no reply: the prompt lands in a chat)
 *
 * Every request carries `requestId` (except the list and the run hand-off) and may fail with `workflowError`.
 * In vite dev the mock bridge (dev/mockBridge.ts) answers the same messages, so there is no local mock here.
 */
import { createSignal } from 'solid-js';
import { bridge, post } from '../../bridge';
import { readPersisted, writePersisted } from '../../persist';
import { onHostMessage } from '../../store';
import type { SidebarProject, SidebarWebviewMessage } from '../../protocol';
import type {
  WorkflowReply,
  WorkflowRequest,
  WorkflowRunRecord,
  WorkflowRuntime,
  WorkflowScope,
  WorkflowSummary,
} from '@engine/workflows/types';

// ---------------------------------------------------------------------------------------------------------------
// State pushed by the engine

const [workflowItems, setWorkflowItems] = createSignal<WorkflowSummary[]>([]);
const [workflowRoots, setWorkflowRoots] = createSignal<{ scope: WorkflowScope; path: string }[]>([]);
/** The project folder the "This project" root was read from (none when no project is open). */
const [workflowProject, setWorkflowProject] = createSignal<string | undefined>();
/** False until the first workflowState arrives, so the panel can tell "loading" from "empty". */
const [workflowsLoaded, setWorkflowsLoaded] = createSignal(false);
/** Bumped on every workflowState, so the open page refetches its runs and files. */
const [workflowRevision, setWorkflowRevision] = createSignal(0);

/** The project folder picked on the Workflows screen; undefined means the folder the app has open. */
const [workflowsPickedProject, setWorkflowsPickedProject] = createSignal<SidebarProject | undefined>(
  readPersisted<SidebarProject | undefined>('workflows.project', undefined),
);

export { workflowItems, workflowProject, workflowRevision, workflowRoots, workflowsLoaded, workflowsPickedProject };

/** Adds the picked project to a workflow message. */
function withProject<T extends object>(body: T): T & { project?: string } {
  const project = workflowsPickedProject()?.path;
  return project ? { ...body, project } : body;
}

const pending = new Map<string, (reply: WorkflowReply) => void>();
let nextId = 0;

onHostMessage(raw => {
  const message = raw as unknown as WorkflowReply;
  if (message.type === 'workflowState') {
    setWorkflowItems(message.items);
    setWorkflowRoots(message.roots);
    setWorkflowProject(message.project);
    setWorkflowsLoaded(true);
    setWorkflowRevision(revision => revision + 1);
    return;
  }
  if ('requestId' in message && pending.has(message.requestId)) {
    pending.get(message.requestId)!(message);
    pending.delete(message.requestId);
  }
});

type WithoutId<T> = T extends unknown ? Omit<T, 'requestId'> : never;

function request(body: WithoutId<Extract<WorkflowRequest, { requestId: string }>>, timeout = 4000): Promise<WorkflowReply | undefined> {
  const requestId = `workflows:${Date.now()}:${nextId++}`;
  return new Promise(resolve => {
    const timer = window.setTimeout(() => {
      pending.delete(requestId);
      resolve(undefined);
    }, timeout);
    pending.set(requestId, reply => {
      window.clearTimeout(timer);
      resolve(reply);
    });
    post({ ...withProject(body), requestId } as unknown as SidebarWebviewMessage);
  });
}

function failure(reply: WorkflowReply | undefined): Error {
  return new Error(reply?.type === 'workflowError' ? reply.message : 'The engine did not answer');
}

// ---------------------------------------------------------------------------------------------------------------
// Public API

/** Asks the engine for a fresh list (the screen calls this when it opens; the engine also pushes on changes). */
export function refreshWorkflows(): void {
  post(withProject({ type: 'workflowList' }) as unknown as SidebarWebviewMessage);
}

/** Picks which project "Project" scope means (undefined = the open folder), then relists. */
export function setWorkflowsProject(project: SidebarProject | undefined): void {
  setWorkflowsPickedProject(project);
  writePersisted('workflows.project', project);
  refreshWorkflows();
}

refreshWorkflows();

export async function readWorkflowFile(id: string, file: string): Promise<string> {
  const reply = await request({
    type: 'readWorkflowFile',
    id,
    file,
  });
  if (reply?.type === 'workflowFileContent') return reply.content;
  throw failure(reply);
}

export async function saveWorkflowFile(id: string, file: string, content: string): Promise<WorkflowSummary> {
  const reply = await request({
    type: 'saveWorkflowFile',
    id,
    file,
    content,
  });
  if (reply?.type !== 'workflowSaved') throw failure(reply);
  setWorkflowItems(items => items.map(item => (item.id === reply.item.id ? reply.item : item)));
  return reply.item;
}

export async function createWorkflow(scope: WorkflowScope, topic: string[], name: string, runtime: WorkflowRuntime): Promise<WorkflowSummary> {
  const reply = await request(
    {
      type: 'createWorkflow',
      scope,
      topic,
      name,
      runtime,
    },
    8000,
  );
  if (reply?.type !== 'workflowSaved') throw failure(reply);
  // The engine pushes a fresh workflowState too; add it now so it can be selected at once.
  setWorkflowItems(items => [...items.filter(item => item.id !== reply.item.id), reply.item]);
  return reply.item;
}

export async function removeWorkflow(id: string): Promise<void> {
  const reply = await request({
    type: 'removeWorkflow',
    id,
  });
  if (reply?.type !== 'workflowRemoved') throw failure(reply);
  setWorkflowItems(items => items.filter(item => item.id !== id));
}

export async function workflowRuns(id: string, limit = 20): Promise<WorkflowRunRecord[]> {
  const reply = await request({
    type: 'workflowRuns',
    id,
    limit,
  });
  if (reply?.type === 'workflowRunList') return reply.runs;
  throw failure(reply);
}

/** Run button: the engine sends "Run the workflow at <path>." to `chatId`, or to a new chat without one. */
export function askAgentToRunWorkflow(id: string, chatId?: string): void {
  post(withProject(chatId ? { type: 'askAgentToRunWorkflow', id, chatId } : { type: 'askAgentToRunWorkflow', id }) as unknown as SidebarWebviewMessage);
}

/** Absolute path of a file in a workflow folder (or the folder itself). */
export function workflowFilePath(item: WorkflowSummary, file?: string): string {
  const separator = item.path.includes('\\') ? '\\' : '/';
  return file ? `${item.path}${separator}${file.split('/').join(separator)}` : item.path;
}

/** Opens the workflow folder, or one of its files, with the system's default app. */
export function openWorkflowExternally(item: WorkflowSummary, file?: string): void {
  const path = workflowFilePath(item, file).replace(/\\/g, '/');
  bridge().openExternal(`file:///${path.replace(/^\/+/, '')}`);
}

export function canRevealWorkflow(): boolean {
  return !!bridge().revealItem;
}

/** Shows the workflow folder (or a file in it) selected in the OS file manager. */
export function revealWorkflow(item: WorkflowSummary, file?: string): void {
  const reveal = bridge().revealItem;
  if (!reveal) return;
  const root = workflowRoots().find(entry => entry.scope === item.scope)?.path;
  const target = workflowFilePath(item, file);
  if (root && target.toLowerCase().startsWith(root.toLowerCase())) {
    void reveal(root, target.slice(root.length).replace(/^[\\/]+/, ''));
    return;
  }
  void reveal(item.path, file ?? '');
}
