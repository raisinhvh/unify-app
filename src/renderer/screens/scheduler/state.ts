/**
 * What the Scheduler screen knows: the tasks, which page is open and the forms. Plain module state, so a half filled
 * form is still there when the user looks at another task or leaves the screen.
 *
 * The phone view uses this file too, so the desktop's router stays out of it.
 *
 * The engine sends whole tasks. They are merged into the store by id, so only what changed is drawn again.
 */
import { createSignal, onCleanup, onMount } from 'solid-js';
import { createStore, produce, reconcile } from 'solid-js/store';
import { cleanDraft, draftProblem } from '@engine/scheduler/schedule';
import type {
  IntervalUnit,
  ScheduledTask,
  TaskAccess,
  TaskBackground,
  TaskDraft,
  TaskSchedule,
} from '@engine/scheduler/types';
import type { NoticeData } from '../../components/Notice';
import { isNoFolder, selectedProject } from '../chats/projects';
import { onSchedulerPush, schedulerRequest } from './adapter';
import { workDays } from './format';

/** The page key of the form for a new task; every other key is a task's id. */
export const newTaskKey = 'new';

interface SchedulerStore {
  status: 'loading' | 'ready' | 'failed';
  /** Why loading failed. */
  problem: string;
  tasks: ScheduledTask[];
}

const [store, setStore] = createStore<SchedulerStore>({
  status: 'loading',
  problem: '',
  tasks: [],
});

export const schedulerStore = store;

const [selectedKey, setSelectedKey] = createSignal('');
/** In a narrow screen: whether the page covers the list. */
const [pageOpen, setPageOpen] = createSignal(false);
const [notice, setNotice] = createSignal<NoticeData>();
const [clock, setClock] = createSignal(Date.now());

export { clock, notice, pageOpen, setNotice, setPageOpen };

const clockStep = 10_000;

/** Keeps the relative times right while the screen is shown. */
export function keepTime(): void {
  onMount(() => {
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), clockStep);
    onCleanup(() => window.clearInterval(timer));
  });
}

export const findTask = (id: string): ScheduledTask | undefined => store.tasks.find(task => task.id === id);

/** What the page shows: the new task form, or the chosen task, or else the first one. */
export function openKey(): string | undefined {
  const key = selectedKey();
  if (key === newTaskKey || findTask(key)) return key;
  return store.tasks[0]?.id;
}

export function selectTask(id: string): void {
  setSelectedKey(id);
  setPageOpen(true);
}

function report(error: unknown): void {
  setNotice({
    message: error instanceof Error ? error.message : String(error),
    tone: 'error',
  });
}

/** Newest first. Not by next run: rows would change places whenever a task runs or is switched off. */
const inOrder = (tasks: ScheduledTask[]): ScheduledTask[] => (
  [...tasks].sort((first, second) => second.createdAt - first.createdAt)
);

function upsert(task: ScheduledTask): void {
  setClock(Date.now());
  const index = store.tasks.findIndex(item => item.id === task.id);
  if (index >= 0) setStore('tasks', index, reconcile(task, { key: 'id' }));
  else setStore('tasks', inOrder([...store.tasks, task]));
}

function remove(id: string): void {
  if (openKey() === id) {
    setSelectedKey('');
    setPageOpen(false);
  }
  setStore('tasks', tasks => tasks.filter(task => task.id !== id));
  closeForm(id);
}

onSchedulerPush(push => {
  if (push.type === 'schedulerChanged') upsert(push.task);
  else remove(push.id);
});

/** Loads everything. Called each time the screen opens, so it also catches up after the engine was restarted. */
export async function openScheduler(): Promise<void> {
  if (store.status === 'failed') setStore('status', 'loading');
  try {
    const { tasks } = await schedulerRequest('schedulerOpen', {});
    setStore('tasks', reconcile(inOrder(tasks), { key: 'id' }));
    setStore('status', 'ready');
  } catch (error) {
    // What is on the screen stays when only a reload failed.
    if (store.status === 'ready') {
      report(error);
      return;
    }
    setStore({
      status: 'failed',
      problem: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Runs a request that answers with nothing; a failure becomes a notice. True when it worked. */
async function attempt(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (error) {
    report(error);
    return false;
  }
}

/** The switch moves at once and goes back when the engine says no. */
export async function toggleTask(id: string, enabled: boolean): Promise<void> {
  const setEnabled = (on: boolean) => setStore('tasks', task => task.id === id, 'enabled', on);
  setEnabled(enabled);
  if (!await attempt(() => schedulerRequest('schedulerToggle', { id, enabled }))) setEnabled(!enabled);
}

export const runTask = (id: string) => attempt(() => schedulerRequest('schedulerRun', { id }));
export const stopTask = (id: string) => attempt(() => schedulerRequest('schedulerStop', { id }));
export const deleteTask = async (id: string): Promise<boolean> => {
  const deleted = await attempt(() => schedulerRequest('schedulerDelete', { id }));
  if (deleted) remove(id);
  return deleted;
};

// ---------------------------------------------------------------- forms

/** What is typed, as typed. Each kind of schedule keeps its own fields, so trying another kind loses nothing. */
export interface TaskForm {
  name: string;
  prompt: string;
  project?: { name: string; path: string };
  /** '' follows the model that is selected when the task runs. */
  model: string;
  kind: TaskSchedule['kind'];
  /** "2027-01-08" */
  onceDate: string;
  /** "14:00" */
  onceTime: string;
  every: string;
  unit: IntervalUnit;
  days: number[];
  time: string;
  background: TaskBackground;
  access: TaskAccess;
  /** Save was pressed once, so missing fields are pointed out. */
  tried: boolean;
  saving: boolean;
  /** Why the engine did not save it. */
  problem: string;
}

/** The open forms by page key. A task with a form shows the form in place of its details. */
const [forms, setForms] = createStore<Record<string, TaskForm | undefined>>({});

export const formOf = (key: string): TaskForm | undefined => forms[key];

const twoDigits = (value: number): string => String(value).padStart(2, '0');

const dateField = (date: Date): string => (
  `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`
);

const timeField = (date: Date): string => `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;

function newForm(): TaskForm {
  const project = selectedProject();
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  return {
    name: '',
    prompt: '',
    project: project && !isNoFolder(project) ? { name: project.name, path: project.path } : undefined,
    model: '',
    kind: 'weekly',
    onceDate: dateField(tomorrow),
    onceTime: '09:00',
    every: '2',
    unit: 'hours',
    days: [...workDays],
    time: '09:00',
    background: 'tray',
    access: 'ask',
    tried: false,
    saving: false,
    problem: '',
  };
}

function formFromTask(task: ScheduledTask): TaskForm {
  const { schedule } = task;
  const form: TaskForm = {
    ...newForm(),
    name: task.name,
    prompt: task.prompt,
    project: task.project ? { ...task.project } : undefined,
    model: task.model ?? '',
    kind: schedule.kind,
    background: task.background,
    access: task.access,
  };
  if (schedule.kind === 'once') {
    const at = new Date(schedule.at);
    form.onceDate = dateField(at);
    form.onceTime = timeField(at);
  } else if (schedule.kind === 'interval') {
    form.every = String(schedule.every);
    form.unit = schedule.unit;
  } else {
    form.days = [...schedule.days];
    form.time = schedule.time;
  }
  return form;
}

/** Opens the form for a new task, with what was typed in it before. */
export function startNewTask(): void {
  if (!forms[newTaskKey]) setForms(newTaskKey, newForm());
  selectTask(newTaskKey);
}

export function editTask(task: ScheduledTask): void {
  if (!forms[task.id]) setForms(task.id, formFromTask(task));
  selectTask(task.id);
}

export function changeForm(key: string, changes: Partial<TaskForm>): void {
  if (forms[key]) setForms(key, { ...changes, problem: '' });
}

/** Takes the form away with everything typed in it. */
export function closeForm(key: string): void {
  setForms(produce(all => {
    delete all[key];
  }));
  if (key === newTaskKey && selectedKey() === newTaskKey) {
    setSelectedKey('');
    setPageOpen(false);
  }
}

/** The schedule in the form. Fields that are empty or wrong come out as NaN, which draftProblem rejects. */
export function formSchedule(form: TaskForm): TaskSchedule {
  switch (form.kind) {
    case 'once':
      return {
        kind: 'once',
        at: new Date(`${form.onceDate}T${form.onceTime}`).getTime(),
      };
    case 'interval':
      return {
        kind: 'interval',
        every: form.every.trim() ? Number(form.every) : Number.NaN,
        unit: form.unit,
      };
    case 'weekly':
      return {
        kind: 'weekly',
        days: [...form.days],
        time: form.time,
      };
  }
}

export interface FormProblems {
  name?: string;
  prompt?: string;
  schedule?: string;
}

const validDraft: TaskDraft = {
  name: 'Task',
  prompt: 'Task',
  schedule: {
    kind: 'interval',
    every: 1,
    unit: 'hours',
  },
  background: 'tray',
  access: 'ask',
};

/** draftProblem names one problem at a time, so each field is checked in a draft that is fine apart from it. */
export function formProblems(form: TaskForm, now: number): FormProblems {
  const schedule = formSchedule(form);
  const passed = schedule.kind === 'once' && schedule.at <= now;
  return {
    name: draftProblem({ ...validDraft, name: form.name }),
    prompt: draftProblem({ ...validDraft, prompt: form.prompt }),
    schedule: draftProblem({ ...validDraft, schedule }) ?? (passed ? 'That time has passed. Choose a later one.' : undefined),
  };
}

/** Saves the form. False when something is missing or the engine refused; what was typed stays either way. */
export async function saveForm(key: string): Promise<boolean> {
  const form = forms[key];
  if (!form || form.saving) return false;
  const now = Date.now();
  setClock(now);
  setForms(key, { tried: true, problem: '' });
  const problems = formProblems(form, now);
  if (problems.name || problems.prompt || problems.schedule) return false;
  const draft = cleanDraft({
    name: form.name,
    prompt: form.prompt,
    project: form.project,
    model: form.model || undefined,
    schedule: formSchedule(form),
    background: form.background,
    access: form.access,
  });
  setForms(key, 'saving', true);
  try {
    const task = await schedulerRequest('schedulerSave', {
      ...(key === newTaskKey ? {} : { id: key }),
      draft,
    });
    upsert(task);
    const stillOpen = openKey() === key;
    if (key === newTaskKey && stillOpen) selectTask(task.id);
    closeForm(key);
    return true;
  } catch (error) {
    if (forms[key]) {
      setForms(key, {
        saving: false,
        problem: error instanceof Error ? error.message : String(error),
      });
    }
    return false;
  }
}
