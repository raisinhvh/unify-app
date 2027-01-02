/**
 * Scheduler: an app (`apps.scheduler`) that starts agent tasks by itself. This is the contract between the engine and
 * every screen that shows it. Nothing here may import engine or renderer code.
 *
 *   request  { type, requestId, ...fields }, answered by one schedulerReply with the same requestId
 *   push     schedulerChanged and schedulerRemoved, sent whenever a task changes
 */

export type IntervalUnit = 'minutes' | 'hours';

/** All times are the PC's local time. */
export type TaskSchedule =
  | { kind: 'once'; at: number }
  | { kind: 'interval'; every: number; unit: IntervalUnit }
  /** `days` are Date.getDay() numbers (0 is Sunday); all seven means daily. `time` is "HH:MM", 24 hours. */
  | { kind: 'weekly'; days: number[]; time: string };

/**
 * tray   closing the window keeps Unify in the tray, so the task still runs
 * open   the task only runs while the window is open
 */
export type TaskBackground = 'tray' | 'open';

/**
 * ask    follows the approval setting; a request waits until the user answers it
 * full   the agent never stops to ask, during this task's runs only
 */
export type TaskAccess = 'ask' | 'full';

/** What the user fills in. */
export interface TaskDraft {
  name: string;
  prompt: string;
  /** Left out: the agent works in an empty folder of its own. */
  project?: { name: string; path: string };
  /** Model name as the model picker gives it. Left out: the model that is selected when the task runs. */
  model?: string;
  schedule: TaskSchedule;
  background: TaskBackground;
  access: TaskAccess;
}

/**
 * waiting   the agent needs the user (an approval or a question)
 * stopped   the user stopped it, or Unify was closed
 * skipped   it was due while the run before it was still going, so it was not started
 */
export type TaskRunState = 'running' | 'waiting' | 'done' | 'failed' | 'stopped' | 'skipped';

export interface TaskRun {
  id: string;
  /** Every run has a chat of its own. Missing when none was made. */
  chatId?: string;
  state: TaskRunState;
  startedAt: number;
  endedAt?: number;
  /** One plain line: the start of the agent's reply, what it waits for, or what went wrong. */
  note?: string;
  /** Started with "Run now". */
  manual?: boolean;
  /** It was due while Unify could not run it, and was caught up later. */
  late?: boolean;
}

export interface ScheduledTask extends TaskDraft {
  id: string;
  enabled: boolean;
  createdAt: number;
  /** Missing while the task is off, and after a one-time task has run. */
  nextRunAt?: number;
  /** Newest first, at most MAX_RUNS. */
  runs: TaskRun[];
}

export const MAX_RUNS = 20;
export const MIN_INTERVAL_MINUTES = 5;

export type SchedulerRequest =
  | { type: 'schedulerOpen' }
  /** Without `id` it makes a new task, which is on. */
  | { type: 'schedulerSave'; id?: string; draft: TaskDraft }
  | { type: 'schedulerToggle'; id: string; enabled: boolean }
  /** Starts the task now. Its schedule does not change. */
  | { type: 'schedulerRun'; id: string }
  | { type: 'schedulerStop'; id: string }
  /** Chats of earlier runs stay. */
  | { type: 'schedulerDelete'; id: string };

export const SCHEDULER_REQUEST_TYPES = [
  'schedulerOpen', 'schedulerSave', 'schedulerToggle', 'schedulerRun', 'schedulerStop', 'schedulerDelete',
] as const satisfies readonly SchedulerRequest['type'][];

export interface SchedulerReplyData {
  schedulerOpen: { tasks: ScheduledTask[] };
  schedulerSave: ScheduledTask;
}

export type SchedulerReply =
  | { type: 'schedulerReply'; requestId?: string; ok: true; data?: unknown }
  | { type: 'schedulerReply'; requestId?: string; ok: false; message: string };

export type SchedulerPush =
  | { type: 'schedulerChanged'; task: ScheduledTask }
  | { type: 'schedulerRemoved'; id: string };

export const isActiveRun = (run: TaskRun): boolean => run.state === 'running' || run.state === 'waiting';
