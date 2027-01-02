/** When tasks run, and whether a draft can be saved. Pure, so screens use it too (to show the next run while editing). */
import { MIN_INTERVAL_MINUTES, type TaskDraft, type TaskSchedule } from './types';

const MINUTE = 60_000;
const MAX_INTERVAL_MINUTES = 60 * 24 * 365;
const MAX_NAME = 100;
const MAX_PROMPT = 20_000;
const timePattern = /^([01]\d|2[0-3]):([0-5]\d)$/;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

const intervalMinutes = (schedule: Extract<TaskSchedule, { kind: 'interval' }>): number =>
  schedule.every * (schedule.unit === 'hours' ? 60 : 1);

/**
 * The first run after `after`. Intervals count from `anchor` (when the schedule was set), so a late or a manual run does
 * not move them. Undefined when there is none.
 */
export function nextRun(schedule: TaskSchedule, after: number, anchor: number): number | undefined {
  if (schedule.kind === 'once') return schedule.at > after ? schedule.at : undefined;
  if (schedule.kind === 'interval') {
    const step = intervalMinutes(schedule) * MINUTE;
    const passed = Math.max(0, Math.floor((after - anchor) / step));
    return anchor + (passed + 1) * step;
  }
  const match = timePattern.exec(schedule.time);
  if (!match) return undefined;
  const from = new Date(after);
  // Built from calendar parts, so a run stays at the same clock time when daylight saving changes.
  for (let day = 0; day <= 7; day += 1) {
    const date = new Date(from.getFullYear(), from.getMonth(), from.getDate() + day, Number(match[1]), Number(match[2]));
    if (date.getTime() > after && schedule.days.includes(date.getDay())) return date.getTime();
  }
  return undefined;
}

function scheduleProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return 'Choose when the task runs.';
  if (value.kind === 'once') return Number.isFinite(value.at) ? undefined : 'Choose a date and time.';
  if (value.kind === 'interval') {
    if ((value.unit !== 'minutes' && value.unit !== 'hours') || !Number.isInteger(value.every)) return 'Enter a whole number of minutes or hours.';
    const minutes = intervalMinutes(value as Extract<TaskSchedule, { kind: 'interval' }>);
    if (minutes < MIN_INTERVAL_MINUTES) return `The shortest interval is ${MIN_INTERVAL_MINUTES} minutes.`;
    return minutes > MAX_INTERVAL_MINUTES ? 'The longest interval is a year.' : undefined;
  }
  if (value.kind === 'weekly') {
    const { days, time } = value;
    if (!Array.isArray(days) || !days.length) return 'Choose at least one day.';
    if (!days.every(day => Number.isInteger(day) && day >= 0 && day <= 6)) return 'Choose days of the week.';
    return typeof time === 'string' && timePattern.test(time) ? undefined : 'Choose a time.';
  }
  return 'Choose when the task runs.';
}

/** Why a draft cannot be saved, in words for the user. Undefined when it can. */
export function draftProblem(value: unknown): string | undefined {
  if (!isRecord(value)) return 'The task is not complete.';
  if (typeof value.name !== 'string' || !value.name.trim()) return 'Give the task a name.';
  if (value.name.length > MAX_NAME) return `Keep the name under ${MAX_NAME} characters.`;
  if (typeof value.prompt !== 'string' || !value.prompt.trim()) return 'Write what the agent should do.';
  if (value.prompt.length > MAX_PROMPT) return 'The instructions are too long.';
  if (value.project !== undefined) {
    const { project } = value;
    if (!isRecord(project) || typeof project.name !== 'string' || typeof project.path !== 'string' || !project.path) return 'Choose a project.';
  }
  if (value.model !== undefined && typeof value.model !== 'string') return 'Choose a model.';
  if (value.background !== 'tray' && value.background !== 'open') return 'Choose what happens when the window is closed.';
  if (value.access !== 'ask' && value.access !== 'full') return 'Choose what the agent may do.';
  return scheduleProblem(value.schedule);
}

/** A copy with only the known fields. Call it on drafts without a problem. */
export function cleanDraft(draft: TaskDraft): TaskDraft {
  const { schedule } = draft;
  const model = draft.model?.trim();
  return {
    name: draft.name.trim(),
    prompt: draft.prompt.trim(),
    ...(draft.project ? { project: { name: draft.project.name, path: draft.project.path } } : {}),
    ...(model ? { model } : {}),
    schedule: schedule.kind === 'once'
      ? { kind: 'once', at: schedule.at }
      : schedule.kind === 'interval'
        ? { kind: 'interval', every: schedule.every, unit: schedule.unit }
        : { kind: 'weekly', days: [...new Set(schedule.days)].sort((a, b) => a - b), time: schedule.time },
    background: draft.background,
    access: draft.access,
  };
}
