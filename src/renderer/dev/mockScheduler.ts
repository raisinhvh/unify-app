/**
 * Mock of the Scheduler engine for vite dev. Answers every request, pushes changes and lets runs go through their
 * states, but starts nothing by the clock.
 *
 *   ?scheduler=empty   no tasks yet
 *   ?scheduler=error   the first load fails, and so does every save
 */
import { draftProblem, nextRun } from '@engine/scheduler/schedule';
import {
  isActiveRun,
  MAX_RUNS,
  type ScheduledTask,
  type SchedulerPush,
  type SchedulerReply,
  type SchedulerRequest,
  type TaskRun,
} from '@engine/scheduler/types';
import type { SidebarHostMessage, SidebarWebviewMessage } from '../protocol';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const unify = { name: 'Unify', path: 'C:/Users/User/Documents/Projects/Programs/Unify' };
const tycoon = { name: 'roblox-tycoon', path: 'C:/Users/User/Documents/Projects/Games/roblox-tycoon' };
const portfolio = { name: 'portfolio-site', path: 'C:/Users/User/Documents/Projects/Web/portfolio-site' };

/** Today's date moved by some days, at a clock time. */
function at(now: number, days: number, hours: number, minutes = 0): number {
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  return date.setHours(hours, minutes, 0, 0);
}

function sampleTasks(now: number): ScheduledTask[] {
  const tasks: ScheduledTask[] = [
    {
      id: 'task-review',
      name: 'Review yesterday\'s changes',
      prompt: [
        'Look at everything that was committed since yesterday morning.',
        '',
        'Check for bugs, missing error handling and tests that no longer match the code. Fix small problems yourself and run the tests afterwards.',
        'Write down anything larger as a short list with the file and the line, the most important one first.',
        'Skip generated files and everything in tools/out.',
        'Do not commit anything. Leave the changes in the working copy, so that I can read them first.',
        'If nothing was committed, say so in one line and stop.',
      ].join('\n'),
      project: unify,
      model: 'opus-5.5',
      schedule: { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '09:00' },
      background: 'tray',
      access: 'ask',
      enabled: true,
      createdAt: now - 2 * day,
      runs: [
        {
          id: 'run-r1',
          chatId: 's-release',
          state: 'done',
          startedAt: now - 3 * hour,
          endedAt: now - 3 * hour + 6 * minute,
          note: 'Read 14 commits, fixed a missing await in the updater and added a test for it.',
        },
        {
          id: 'run-r2',
          chatId: 's-hub',
          state: 'done',
          startedAt: at(now, -1, 11, 42),
          endedAt: at(now, -1, 11, 51),
          note: 'Nothing to fix. Two larger points are listed in the chat.',
          late: true,
        },
        {
          id: 'run-r3',
          chatId: 's-mistral',
          state: 'stopped',
          startedAt: at(now, -2, 16, 20),
          endedAt: at(now, -2, 16, 21),
          manual: true,
        },
        {
          id: 'run-r4',
          state: 'skipped',
          startedAt: at(now, -3, 9),
          endedAt: at(now, -3, 9),
          note: 'The run before it was still going.',
        },
        {
          id: 'run-r5',
          chatId: 's-old1',
          state: 'failed',
          startedAt: at(now, -4, 9),
          endedAt: at(now, -4, 9) + 48_000,
          note: 'The usage limit of Claude Max was reached. It resets at 13:00.',
        },
        {
          id: 'run-r6',
          chatId: 's-old2',
          state: 'done',
          startedAt: at(now, -5, 9),
          endedAt: at(now, -5, 9) + 72 * minute,
          note: 'Fixed three type errors in the pane layout and ran all the tests.',
        },
      ],
    },
    {
      id: 'task-deps',
      name: 'Update dependencies',
      prompt: 'Update the packages that have a new minor or patch version, run the tests and undo an update that breaks them.',
      project: tycoon,
      schedule: { kind: 'weekly', days: [1], time: '07:30' },
      background: 'tray',
      access: 'ask',
      enabled: true,
      createdAt: now - 3 * day,
      runs: [
        {
          id: 'run-d1',
          chatId: 's-conveyor',
          state: 'waiting',
          startedAt: now - 12 * minute,
          note: 'Wants to run npm install',
        },
        {
          id: 'run-d2',
          chatId: 's-rebirth',
          state: 'done',
          startedAt: at(now, -7, 7, 30),
          endedAt: at(now, -7, 7, 41),
          note: 'Updated 6 packages. All tests pass.',
        },
      ],
    },
    {
      id: 'task-crashes',
      name: 'Watch the crash reports',
      prompt: 'Read the new crash reports, group the ones with the same cause and find the line that causes each group.',
      project: unify,
      model: 'sonnet-5.5',
      schedule: { kind: 'interval', every: 2, unit: 'hours' },
      background: 'tray',
      access: 'full',
      enabled: true,
      createdAt: now - 4 * day,
      runs: [
        {
          id: 'run-c1',
          chatId: 's-acp',
          state: 'running',
          startedAt: now - 4 * minute,
          note: 'Reading 3 new reports',
        },
        {
          id: 'run-c2',
          chatId: 's-pane',
          state: 'done',
          startedAt: now - 2 * hour - 4 * minute,
          endedAt: now - 2 * hour - 2 * minute,
          note: 'No new reports.',
        },
      ],
    },
    {
      id: 'task-release',
      name: 'Publish the release notes',
      prompt: 'Turn the changelog into release notes in the style of the last ones.',
      project: unify,
      schedule: { kind: 'once', at: at(now, 6, 14) },
      background: 'open',
      access: 'ask',
      enabled: true,
      createdAt: now - 5 * day,
      runs: [],
    },
    {
      id: 'task-links',
      name: 'Check every link and every picture on the portfolio site and fix the broken ones',
      prompt: 'Open each page, follow every link and fix what is broken.',
      project: portfolio,
      schedule: { kind: 'weekly', days: [1, 3, 5], time: '18:15' },
      background: 'tray',
      access: 'ask',
      enabled: true,
      createdAt: now - 6 * day,
      runs: [
        {
          id: 'run-l1',
          chatId: 's-hero',
          state: 'failed',
          startedAt: at(now, -1, 18, 15),
          endedAt: at(now, -1, 18, 16),
          note: 'The site did not answer.',
        },
      ],
    },
    {
      id: 'task-tidy',
      name: 'Tidy the downloads folder',
      prompt: 'Sort the files in Downloads into folders by kind. Delete nothing.',
      schedule: { kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '20:00' },
      background: 'open',
      access: 'ask',
      enabled: false,
      createdAt: now - 7 * day,
      runs: [
        {
          id: 'run-t1',
          chatId: 's-assets',
          state: 'done',
          startedAt: at(now, -9, 20),
          endedAt: at(now, -9, 20, 2),
          note: 'Moved 31 files.',
        },
      ],
    },
  ];
  for (const task of tasks) {
    if (!task.enabled) continue;
    const anchor = task.schedule.kind === 'interval' ? now - 2 * hour - 4 * minute : task.createdAt;
    task.nextRunAt = nextRun(task.schedule, now, anchor);
  }
  return tasks;
}

export function createMockScheduler(
  emit: (message: SidebarHostMessage) => void,
  mode: string | null,
): (message: SidebarWebviewMessage) => boolean {
  let tasks = mode === 'empty' ? [] : sampleTasks(Date.now());
  let failLoad = mode === 'error';
  const failSaves = mode === 'error';
  let counter = 0;

  const send = (message: SchedulerReply | SchedulerPush) => (
    emit(structuredClone(message) as unknown as SidebarHostMessage)
  );
  const changed = (task: ScheduledTask) => send({ type: 'schedulerChanged', task });
  const find = (id: string): ScheduledTask => {
    const task = tasks.find(item => item.id === id);
    if (!task) throw new Error('This task is gone.');
    return task;
  };
  const plan = (task: ScheduledTask) => {
    const now = Date.now();
    task.nextRunAt = task.enabled ? nextRun(task.schedule, now, now) : undefined;
  };

  /** Runs for a while, asks for something and waits there until it is stopped. */
  const start = (task: ScheduledTask) => {
    const run: TaskRun = {
      id: `run-${Date.now()}-${counter++}`,
      chatId: 's-acp',
      state: 'running',
      startedAt: Date.now(),
      manual: true,
    };
    task.runs = [run, ...task.runs].slice(0, MAX_RUNS);
    changed(task);
    window.setTimeout(() => {
      if (run.state !== 'running') return;
      run.state = task.access === 'full' ? 'done' : 'waiting';
      run.note = task.access === 'full' ? 'Finished without problems.' : 'Wants to run npm test';
      if (run.state === 'done') run.endedAt = Date.now();
      changed(task);
    }, 6000);
  };

  const answer = (request: SchedulerRequest): unknown => {
    switch (request.type) {
      case 'schedulerOpen':
        if (failLoad) {
          failLoad = false;
          throw new Error('The saved tasks could not be read.');
        }
        return { tasks };
      case 'schedulerSave': {
        if (failSaves) throw new Error('The task could not be saved because the disk is full.');
        const problem = draftProblem(request.draft);
        if (problem) throw new Error(problem);
        if (!request.id) {
          const task: ScheduledTask = {
            ...request.draft,
            id: `task-${Date.now()}-${counter++}`,
            enabled: true,
            createdAt: Date.now(),
            runs: [],
          };
          plan(task);
          tasks = [task, ...tasks];
          changed(task);
          return task;
        }
        const before = find(request.id);
        const task: ScheduledTask = {
          ...request.draft,
          id: before.id,
          enabled: before.enabled,
          createdAt: before.createdAt,
          runs: before.runs,
        };
        plan(task);
        tasks = tasks.map(item => (item.id === task.id ? task : item));
        changed(task);
        return task;
      }
      case 'schedulerToggle': {
        const task = find(request.id);
        task.enabled = request.enabled;
        plan(task);
        changed(task);
        return undefined;
      }
      case 'schedulerRun': {
        const task = find(request.id);
        if (task.runs.some(isActiveRun)) throw new Error('This task is already running.');
        start(task);
        return undefined;
      }
      case 'schedulerStop': {
        const task = find(request.id);
        const run = task.runs.find(isActiveRun);
        if (run) {
          run.state = 'stopped';
          run.endedAt = Date.now();
          changed(task);
        }
        return undefined;
      }
      case 'schedulerDelete':
        tasks = tasks.filter(task => task.id !== request.id);
        send({ type: 'schedulerRemoved', id: request.id });
        return undefined;
    }
  };

  return raw => {
    const request = raw as unknown as SchedulerRequest & { requestId?: string };
    if (!request.type.startsWith('scheduler')) return false;
    const { requestId } = request;
    window.setTimeout(() => {
      try {
        send({
          type: 'schedulerReply',
          requestId,
          ok: true,
          data: answer(request),
        });
      } catch (error) {
        send({
          type: 'schedulerReply',
          requestId,
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }, 120);
    return true;
  };
}
