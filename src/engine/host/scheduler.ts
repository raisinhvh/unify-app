/**
 * Scheduler: connects engine/scheduler/manager.ts to chats. Every run is a normal chat of its own that the user can
 * open and write in. Scheduler is an app the user enables (`apps.scheduler`): while it is off nothing here runs.
 */
import type { Host as ExtensionHost } from '../extension';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { SMART_AUTO } from '../runtime/smartAuto';
import { isWindowOpen, onWindowOpenChange, setSchedulerKeepsRunning } from '../scheduler/background';
import { createScheduler, type RunResult, type Scheduler, type TaskRunner } from '../scheduler/manager';
import type { SchedulerReply, SchedulerRequest, TaskDraft } from '../scheduler/types';
import type { SidebarHostMessage } from '../sidebar/view';
import { getUnifyFeature, onUnifyFeatureChange, unifyHome } from '../unify/settings';
import type { Chat, SessionRecord } from './types';

const SCHEDULER_OFF = 'Scheduler is turned off. Enable it in Apps.';
const POLL_MS = 400;

interface ActiveRun {
  fullAccess: boolean;
  /** Set when the run has to end. Its turn may not have begun yet. */
  stopping: boolean;
}

interface HostScheduler {
  manager?: Scheduler;
  /** Runs going on, by chat. */
  runs: Map<string, ActiveRun>;
  /** Unify is closing: chats are already being taken down. */
  closing?: boolean;
}

/** Keyed by host instead of being a field, so the functions below work on the partial hosts of tests. */
const hosts = new WeakMap<object, HostScheduler>();

const schedulerEnabled = (): boolean => getUnifyFeature('apps.scheduler');

/** The approval mode of a chat: the user's setting, except during a scheduled run with full access. */
export function approvalModeOf(host: ExtensionHost, chat: Chat): ExtensionHost['approvalMode'] {
  return hosts.get(host)?.runs.get(chat.record.id)?.fullAccess ? 'full' : host.approvalMode;
}

/** A scheduled run starts while the user may be away, so its requests stay open until they are answered. */
export function waitsForUser(host: ExtensionHost, chatId: string): boolean {
  return !!hosts.get(host)?.runs.has(chatId);
}

/** Whether the chat may not ask the user anything, because its task has full access. */
export function runsUnattended(host: ExtensionHost, chatId: string): boolean {
  return !!hosts.get(host)?.runs.get(chatId)?.fullAccess;
}

const recordOf = (host: ExtensionHost, chatId: string): SessionRecord | undefined =>
  host.chats.get(chatId)?.record ?? host.sessions().find(item => item.id === chatId);

function isFolder(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

/** Whether nothing the chat was asked to do is going on or about to start. */
function isSettled(host: ExtensionHost, chatId: string): boolean {
  const chat = host.chats.get(chatId);
  if (!chat) return true;
  return !chat.running && !chat.jobActive && !chat.queue.length && !host.promptStarts.has(chatId)
    && ![...chat.background.values()].some(task => !task.done);
}

function lastReply(host: ExtensionHost, chatId: string): string | undefined {
  const items = host.transcripts.get(chatId) ?? [];
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.role === 'assistant' && item.text.trim()) return item.text;
  }
  return undefined;
}

const pause = (): Promise<void> => new Promise(resolve => { setTimeout(resolve, POLL_MS); });

/**
 * sendPrompt ends with the first turn, and turns that follow it (queued messages, a checkpoint, results of background
 * agents) begin a moment later. So the run is over when the chat stayed idle for two looks in a row.
 */
async function settle(host: ExtensionHost, chatId: string): Promise<void> {
  let idle = 0;
  while (idle < 2) {
    await pause();
    idle = isSettled(host, chatId) ? idle + 1 : 0;
  }
}

async function runTask(host: ExtensionHost, state: HostScheduler, chatId: string, task: TaskDraft): Promise<RunResult> {
  const run: ActiveRun = { fullAccess: task.access === 'full', stopping: false };
  state.runs.set(chatId, run);
  // A turn that was still starting when the run was stopped is cancelled once it is there.
  const watcher = setInterval(() => {
    const chat = host.chats.get(chatId);
    if (run.stopping && chat?.running && !chat.cancelRequested) host.cancel(true, chatId);
  }, POLL_MS);
  try {
    await host.sendPrompt(task.prompt, undefined, undefined, undefined, 'queue', { chatId });
    await settle(host, chatId);
    if (run.stopping || host.chats.get(chatId)?.cancelRequested) return { state: 'stopped', note: 'You stopped it.' };
    return { state: 'done', note: lastReply(host, chatId) };
  } finally {
    clearInterval(watcher);
    state.runs.delete(chatId);
  }
}

/** The user wrote in it, so it is theirs now: the task itself sends one message. */
const userWroteIn = (host: ExtensionHost, chatId: string): boolean =>
  (host.transcripts.get(chatId) ?? []).filter(item => item.role === 'user' && !item.internal).length > 1;

function taskRunner(host: ExtensionHost, state: HostScheduler): TaskRunner {
  return {
    async createChat(task) {
      if (task.project && !isFolder(task.project.path)) throw new Error(`The project folder is gone: ${task.project.path}`);
      if (task.model && task.model !== SMART_AUTO) {
        const entry = host.availableModel(task.model);
        if (!entry || !host.isUsable(entry)) throw new Error(`${task.model} is not available. Choose another model for this task.`);
      }
      const id = randomUUID();
      await host.newChat(task.project, !task.project, { id, background: true });
      const record = recordOf(host, id);
      if (!record) throw new Error('Unify could not make a chat for this task.');
      record.name = task.name;
      record.renamed = true;
      record.icon = 'schedule';
      if (task.model) record.selectedModelName = task.model;
      await host.saveSession(record, false);
      return id;
    },
    run: (chatId, task) => runTask(host, state, chatId, task),
    stop(chatId) {
      const run = state.runs.get(chatId);
      if (run) run.stopping = true;
      if (!state.closing) host.cancel(true, chatId);
    },
    async deleteChat(chatId) {
      if (!recordOf(host, chatId)) return true;
      if (!isSettled(host, chatId) || host.active?.id === chatId || host.openChatIds.has(chatId) || userWroteIn(host, chatId)) return false;
      await host.deleteSession(chatId);
      return true;
    },
    failed: (task, note) => host.notifyDesktop(`${task.name} failed`, note),
    isWindowOpen,
  };
}

function turnOn(host: ExtensionHost, state: HostScheduler, catchUp: boolean): void {
  if (state.manager) return;
  const manager = createScheduler({
    file: join(unifyHome(), 'scheduler', 'tasks.json'),
    runner: taskRunner(host, state),
    push: message => { void host.sidebar.postMessage(message as unknown as SidebarHostMessage); },
    keepRunning: setSchedulerKeepsRunning,
    log: line => host.output.appendLine(`Scheduler: ${line}`),
  });
  state.manager = manager;
  manager.start({ catchUp });
}

function turnOff(state: HostScheduler, note: string): void {
  state.manager?.dispose(note);
  state.manager = undefined;
}

/** Starts the Scheduler when its app is on, and follows it being turned on and off. Returns the function that ends it. */
export function startScheduler(host: ExtensionHost): () => void {
  const state: HostScheduler = { runs: new Map() };
  hosts.set(host, state);
  // Chats have to be loaded first: a run that is caught up adds one.
  void host.chatsLoaded.then(() => {
    if (!state.closing && schedulerEnabled()) turnOn(host, state, true);
  });
  const unfollowApp = onUnifyFeatureChange(id => {
    if (id !== 'apps.scheduler') return;
    if (schedulerEnabled()) turnOn(host, state, false);
    else turnOff(state, 'Scheduler was turned off.');
  });
  const unfollowWindow = onWindowOpenChange(() => state.manager?.check());
  return () => {
    state.closing = true;
    unfollowApp();
    unfollowWindow();
    turnOff(state, 'Unify was closed during the run.');
  };
}

/** Answers one request of a Scheduler screen. */
export async function handleSchedulerRequest(this: ExtensionHost, message: SchedulerRequest & { requestId?: string }): Promise<void> {
  const answer = (reply: SchedulerReply): void => { void this.sidebar.postMessage(reply as unknown as SidebarHostMessage); };
  const { requestId } = message;
  try {
    const manager = hosts.get(this)?.manager;
    if (!manager) throw new Error(SCHEDULER_OFF);
    answer({ type: 'schedulerReply', requestId, ok: true, data: await manager.request(message) });
  } catch (error) {
    answer({ type: 'schedulerReply', requestId, ok: false, message: error instanceof Error ? error.message : String(error) });
  }
}

/** Called when a chat starts to wait for the user (`reason`), and when one of its requests is settled. */
export function noteSchedulerWaiting(host: ExtensionHost, chatId: string, reason?: string): void {
  const state = hosts.get(host);
  if (!state?.runs.has(chatId)) return;
  const open = [...host.pendingApprovals.values(), ...host.pendingQuestions.values()].some(item => item.sessionId === chatId);
  if (!reason && open) return;
  state.manager?.setWaiting(chatId, reason);
}

export function noteSchedulerDeleted(host: ExtensionHost, chatId: string): void {
  hosts.get(host)?.manager?.chatDeleted(chatId);
}
