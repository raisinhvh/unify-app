/**
 * Keeps the Scheduler's tasks, starts them when they are due and records their runs. It knows nothing of chats beyond
 * the TaskRunner it is given (host/scheduler.ts), so tests run it without an app.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { isRecord, writeJsonFile } from '../unify/requests/state';
import { cleanDraft, draftProblem, nextRun } from './schedule';
import {
  isActiveRun, MAX_RUNS,
  type ScheduledTask, type SchedulerPush, type SchedulerRequest, type TaskDraft, type TaskRun, type TaskRunState, type TaskSchedule,
} from './types';

const MINUTE = 60_000;
/** The clock is compared again at least this often, so sleep and clock changes are noticed. */
const LONGEST_WAIT_MS = MINUTE;
/** A run that starts later than this was caught up. */
const LATE_MS = 2 * MINUTE;
/** Lets accounts and models load before missed tasks are caught up. */
const START_GRACE_MS = 15_000;
/** Only the newest runs of a task keep their chats: a task that runs often would push the user's own chats out. */
export const KEEP_CHATS = 5;
const MAX_NOTE = 200;

export interface RunResult {
  state: 'done' | 'stopped';
  note?: string;
}

export interface TaskRunner {
  createChat(task: TaskDraft): Promise<string>;
  /** Resolves when everything the prompt started is over. Rejects with words for the user when it failed. */
  run(chatId: string, task: TaskDraft): Promise<RunResult>;
  /** Ends the run of this chat, also when its turn has not begun yet. */
  stop(chatId: string): void;
  /** True when the chat is gone. Chats in use or written in by the user stay. */
  deleteChat(chatId: string): Promise<boolean>;
  /** Tells the user that a task went wrong. */
  failed(task: TaskDraft, note: string): void;
  isWindowOpen(): boolean;
}

export interface SchedulerOptions {
  file: string;
  runner: TaskRunner;
  push(message: SchedulerPush): void;
  /** Called after every change, with whether a task needs Unify to go on without its window. */
  keepRunning(value: boolean): void;
  log(line: string): void;
  graceMs?: number;
}

/** `anchor` is when the schedule was set or turned on: intervals count from it. It stays out of what screens get. */
interface SavedTask extends ScheduledTask {
  anchor: number;
}

export interface Scheduler {
  /** With `catchUp`, tasks that were missed while Unify was closed run once; without it they are only noted. */
  start(options: { catchUp: boolean }): void;
  /** `schedulerRun` gives a promise that settles once the run has its chat, or ended without one. */
  request(message: SchedulerRequest): unknown;
  /** Looks for due tasks now. */
  check(): void;
  setWaiting(chatId: string, reason: string | undefined): void;
  chatDeleted(chatId: string): void;
  /** Ends active runs with this note, in the file too, and starts nothing more. */
  dispose(note: string): void;
}

const oneLine = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > MAX_NOTE ? `${line.slice(0, MAX_NOTE - 1).trimEnd()}…` : line;
};
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);
const sameSchedule = (a: TaskSchedule, b: TaskSchedule): boolean => JSON.stringify(a) === JSON.stringify(b);
const activeRun = (task: ScheduledTask): TaskRun | undefined => task.runs.find(isActiveRun);

function toScreen(task: SavedTask): ScheduledTask {
  const { anchor: _anchor, ...shown } = structuredClone(task);
  return shown;
}

function toDraft(task: SavedTask): TaskDraft {
  return cleanDraft(structuredClone(task));
}

const RUN_STATES: readonly TaskRunState[] = ['running', 'waiting', 'done', 'failed', 'stopped', 'skipped'];

const isRun = (value: unknown): value is TaskRun =>
  isRecord(value) && typeof value.id === 'string' && Number.isFinite(value.startedAt) && RUN_STATES.includes(value.state as TaskRunState);

function readTask(value: unknown): SavedTask | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || draftProblem(value)) return undefined;
  const createdAt = Number.isFinite(value.createdAt) ? value.createdAt as number : Date.now();
  return {
    ...cleanDraft(value as unknown as TaskDraft),
    id: value.id,
    enabled: value.enabled === true,
    createdAt,
    anchor: Number.isFinite(value.anchor) ? value.anchor as number : createdAt,
    ...(Number.isFinite(value.nextRunAt) ? { nextRunAt: value.nextRunAt as number } : {}),
    runs: Array.isArray(value.runs) ? value.runs.filter(isRun).slice(0, MAX_RUNS) : [],
  };
}

export function createScheduler(options: SchedulerOptions): Scheduler {
  const { file, runner, log } = options;
  let tasks: SavedTask[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Nothing starts by itself before this time. */
  let quietUntil = 0;
  let disposed = false;

  function load(): void {
    if (!existsSync(file)) return;
    let complete = false;
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (isRecord(saved) && Array.isArray(saved.tasks)) {
        tasks = saved.tasks.flatMap(item => readTask(item) ?? []);
        complete = tasks.length === saved.tasks.length;
      }
    } catch (error) {
      log(`could not read ${file}: ${errorText(error)}`);
    }
    if (complete) return;
    // The next save would lose what could not be read, so the file is kept under another name.
    const aside = `${file}.${Date.now()}.unreadable`;
    try {
      renameSync(file, aside);
      log(`some tasks could not be read; the file is kept as ${aside}`);
    } catch (error) {
      log(`could not set ${file} aside: ${errorText(error)}`);
    }
  }

  function save(): void {
    try { writeJsonFile(file, { version: 1, tasks }); }
    catch (error) { log(`could not save the tasks: ${errorText(error)}`); }
  }

  const needsBackground = (task: SavedTask): boolean =>
    task.background === 'tray' && ((task.enabled && task.nextRunAt !== undefined) || !!activeRun(task));

  function saveAll(): void {
    save();
    options.keepRunning(!disposed && tasks.some(needsBackground));
  }

  function changed(task: SavedTask): void {
    saveAll();
    options.push({ type: 'schedulerChanged', task: toScreen(task) });
  }

  function plan(task: SavedTask, now: number): void {
    const next = task.enabled ? nextRun(task.schedule, now, task.anchor) : undefined;
    if (next === undefined) delete task.nextRunAt;
    else task.nextRunAt = next;
  }

  /** Counts the schedule from now. */
  function restart(task: SavedTask): void {
    const now = Date.now();
    task.anchor = now;
    plan(task, now);
  }

  function addRun(task: SavedTask, run: TaskRun): void {
    // Skips in a row are one entry, so they cannot push the run they wait for out of the list.
    if (run.state === 'skipped' && task.runs[0]?.state === 'skipped') task.runs.shift();
    task.runs.unshift(run);
    task.runs.length = Math.min(task.runs.length, MAX_RUNS);
  }

  function skip(task: SavedTask, note: string): void {
    const now = Date.now();
    addRun(task, { id: randomUUID(), state: 'skipped', startedAt: now, endedAt: now, note });
  }

  function finish(task: SavedTask, run: TaskRun, state: TaskRunState, note?: string): void {
    run.state = state;
    run.endedAt = Date.now();
    if (note) run.note = oneLine(note);
    else delete run.note;
  }

  async function dropOldChats(task: SavedTask): Promise<void> {
    let dropped = false;
    for (const run of task.runs.filter(item => item.chatId).slice(KEEP_CHATS)) {
      const { chatId } = run;
      if (!chatId || isActiveRun(run) || !await runner.deleteChat(chatId)) continue;
      delete run.chatId;
      dropped = true;
    }
    if (dropped && !disposed && tasks.includes(task)) changed(task);
  }

  async function follow(task: SavedTask, run: TaskRun, chatReady: () => void): Promise<void> {
    const draft = toDraft(task);
    try {
      const chatId = await runner.createChat(draft);
      // Stopped while its chat was being made.
      if (!isActiveRun(run)) {
        await runner.deleteChat(chatId);
        return;
      }
      run.chatId = chatId;
      changed(task);
      chatReady();
      void dropOldChats(task).catch(error => log(`could not delete old chats of "${task.name}": ${errorText(error)}`));
      const result = await runner.run(chatId, draft);
      if (!isActiveRun(run)) return;
      finish(task, run, result.state, result.note);
    } catch (error) {
      if (!isActiveRun(run)) return;
      const note = oneLine(errorText(error));
      finish(task, run, 'failed', note);
      log(`"${task.name}" failed: ${note}`);
      runner.failed(draft, note);
    }
    changed(task);
  }

  function launch(task: SavedTask, details: { manual?: true; late?: true }): Promise<void> {
    const run: TaskRun = { id: randomUUID(), state: 'running', startedAt: Date.now(), ...details };
    addRun(task, run);
    changed(task);
    return new Promise(resolve => { void follow(task, run, resolve).finally(resolve); });
  }

  function endRun(task: SavedTask, note: string): void {
    const run = activeRun(task);
    if (!run) return;
    finish(task, run, 'stopped', note);
    if (run.chatId) runner.stop(run.chatId);
  }

  /** A task that only runs with the window open waits for it. */
  const isHeld = (task: SavedTask): boolean => task.background === 'open' && !runner.isWindowOpen();

  function check(): void {
    if (disposed) return;
    const now = Date.now();
    if (now >= quietUntil) {
      for (const task of [...tasks]) {
        const due = task.nextRunAt;
        if (!task.enabled || due === undefined || due > now || isHeld(task)) continue;
        plan(task, now);
        if (activeRun(task)) {
          skip(task, 'The run before it was still going.');
          changed(task);
        } else {
          void launch(task, now - due > LATE_MS ? { late: true } : {});
        }
      }
    }
    wait();
  }

  function wait(): void {
    clearTimeout(timer);
    if (disposed) return;
    const now = Date.now();
    const times = tasks.flatMap(task => task.enabled && task.nextRunAt !== undefined && !isHeld(task) ? task.nextRunAt : []);
    if (!times.length) return;
    const next = Math.max(Math.min(...times), quietUntil);
    timer = setTimeout(check, Math.min(Math.max(next - now, 0), LONGEST_WAIT_MS));
  }

  function find(id: string): SavedTask {
    const task = tasks.find(item => item.id === id);
    if (!task) throw new Error('That task was deleted.');
    return task;
  }

  function requireFuture(schedule: TaskSchedule): void {
    if (schedule.kind === 'once' && schedule.at <= Date.now()) throw new Error('That time has passed. Choose a later one.');
  }

  function saveDraft(id: string | undefined, value: TaskDraft): ScheduledTask {
    const problem = draftProblem(value);
    if (problem) throw new Error(problem);
    const draft = cleanDraft(value);
    const existing = id === undefined ? undefined : find(id);
    const keepsTimes = !!existing && sameSchedule(existing.schedule, draft.schedule);
    if (!keepsTimes) requireFuture(draft.schedule);
    let task: SavedTask;
    if (existing) {
      task = existing;
      // Left out of a draft means "none", so the old values must not stay.
      delete task.project;
      delete task.model;
      Object.assign(task, draft);
    } else {
      const now = Date.now();
      task = { ...draft, id: randomUUID(), enabled: true, createdAt: now, anchor: now, runs: [] };
      tasks.push(task);
    }
    if (!keepsTimes) restart(task);
    changed(task);
    check();
    return toScreen(task);
  }

  function request(message: SchedulerRequest): unknown {
    switch (message.type) {
      case 'schedulerOpen':
        return { tasks: tasks.map(toScreen) };
      case 'schedulerSave':
        return saveDraft(message.id, message.draft);
      case 'schedulerToggle': {
        const task = find(message.id);
        const enabled = message.enabled === true;
        if (task.enabled === enabled) return undefined;
        if (enabled) requireFuture(task.schedule);
        task.enabled = enabled;
        restart(task);
        changed(task);
        wait();
        return undefined;
      }
      case 'schedulerRun': {
        const task = find(message.id);
        if (activeRun(task)) throw new Error('This task is already running.');
        // Answered after the push with the chat: the phone bridge lets that chat notify the phone that asked.
        return launch(task, { manual: true });
      }
      case 'schedulerStop': {
        const task = find(message.id);
        endRun(task, 'You stopped it.');
        changed(task);
        return undefined;
      }
      case 'schedulerDelete': {
        const task = find(message.id);
        endRun(task, 'The task was deleted.');
        tasks = tasks.filter(item => item !== task);
        saveAll();
        options.push({ type: 'schedulerRemoved', id: task.id });
        wait();
        return undefined;
      }
    }
  }

  return {
    start({ catchUp }) {
      load();
      const now = Date.now();
      for (const task of tasks) {
        const run = activeRun(task);
        if (run) finish(task, run, 'stopped', 'Unify was closed during the run.');
        const missed = task.enabled && task.nextRunAt !== undefined && task.nextRunAt <= now;
        if (!missed || catchUp) continue;
        skip(task, 'It was due while Scheduler was turned off.');
        plan(task, now);
      }
      if (catchUp) quietUntil = now + (options.graceMs ?? START_GRACE_MS);
      if (tasks.length) saveAll();
      wait();
    },
    request,
    check,
    setWaiting(chatId, reason) {
      for (const task of tasks) {
        const run = activeRun(task);
        if (run?.chatId !== chatId) continue;
        run.state = reason ? 'waiting' : 'running';
        if (reason) run.note = oneLine(reason);
        else delete run.note;
        changed(task);
      }
    },
    chatDeleted(chatId) {
      for (const task of tasks) {
        const run = task.runs.find(item => item.chatId === chatId);
        if (!run) continue;
        if (isActiveRun(run)) finish(task, run, 'stopped', 'Its chat was deleted.');
        delete run.chatId;
        changed(task);
      }
    },
    dispose(note) {
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      for (const task of tasks) endRun(task, note);
      saveAll();
    },
  };
}
