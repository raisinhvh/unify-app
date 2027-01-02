/** Schedules, times and runs in words. Everything is the PC's local time, written the way its locale writes it. */
import type { ScheduledTask, TaskRun, TaskRunState, TaskSchedule } from '@engine/scheduler/types';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const halfYear = 182 * day;

export const everyDay: readonly number[] = [0, 1, 2, 3, 4, 5, 6];
export const workDays: readonly number[] = [1, 2, 3, 4, 5];

const clockFormat = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
const dayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});
const dayYearFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const shortDayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const longDayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long' });

// 7 January 2024 was a Sunday, which is day 0.
const sampleDay = (weekday: number): Date => new Date(2024, 0, 7 + weekday);

export const shortDay = (weekday: number): string => shortDayFormat.format(sampleDay(weekday));
export const longDay = (weekday: number): string => longDayFormat.format(sampleDay(weekday));

function firstDayOfWeek(): number {
  type WeekInfo = { firstDay?: number };
  try {
    const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
      getWeekInfo?: () => WeekInfo;
      weekInfo?: WeekInfo;
    };
    const first = locale.getWeekInfo?.().firstDay ?? locale.weekInfo?.firstDay ?? 1;
    // Intl counts Sunday as 7.
    return first % 7;
  } catch {
    return 1;
  }
}

/** The days of the week in the order this PC's locale shows them. */
export const weekOrder: readonly number[] = (() => {
  const first = firstDayOfWeek();
  return everyDay.map(offset => (first + offset) % 7);
})();

export const sameDays = (first: readonly number[], second: readonly number[]): boolean => (
  first.length === second.length && first.every(weekday => second.includes(weekday))
);

export const clockTime = (at: number): string => clockFormat.format(at);

/** "Fri 8 Jan", with the year only when the date could be mistaken without it. */
function dateWords(at: number, now: number): string {
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  const clear = sameYear || Math.abs(at - now) < halfYear;
  return (clear ? dayFormat : dayYearFormat).format(at).replace(',', '');
}

const startOfDay = (at: number): number => new Date(at).setHours(0, 0, 0, 0);

/** "today", "tomorrow", "yesterday" or the date. */
function dayWords(at: number, now: number): string {
  // Rounded, because a day is 23 or 25 hours long when daylight saving changes.
  const days = Math.round((startOfDay(at) - startOfDay(now)) / day);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  return dateWords(at, now);
}

/** "tomorrow at 09:00", to use inside a sentence. */
export const momentWords = (at: number, now: number): string => `${dayWords(at, now)} at ${clockTime(at)}`;

export const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** "09:00" as this PC's locale writes it. */
function timeOfDay(time: string): string {
  const [hours, minutes] = time.split(':').map(Number);
  return clockTime(new Date(2024, 0, 7, hours, minutes).getTime());
}

function daysWords(days: readonly number[]): string {
  if (sameDays(days, everyDay)) return 'Every day';
  if (sameDays(days, workDays)) return 'Weekdays';
  const names = weekOrder.filter(weekday => days.includes(weekday)).map(shortDay);
  if (names.length < 2) return names.length ? `Every ${longDay(days[0])}` : 'No days';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Whether two schedules mean the same. */
export function sameSchedule(first: TaskSchedule, second: TaskSchedule): boolean {
  if (first.kind === 'once') return second.kind === 'once' && first.at === second.at;
  if (first.kind === 'interval') {
    return second.kind === 'interval' && first.every === second.every && first.unit === second.unit;
  }
  return second.kind === 'weekly' && first.time === second.time && sameDays(first.days, second.days);
}

export function scheduleWords(schedule: TaskSchedule, now: number): string {
  switch (schedule.kind) {
    case 'once':
      return `Once, ${dateWords(schedule.at, now)} at ${clockTime(schedule.at)}`;
    case 'interval': {
      const unit = schedule.unit === 'hours' ? 'hour' : 'minute';
      return schedule.every === 1 ? `Every ${unit}` : `Every ${schedule.every} ${unit}s`;
    }
    case 'weekly':
      return `${daysWords(schedule.days)} at ${timeOfDay(schedule.time)}`;
  }
}

// Non-breaking spaces, so "in 2 days" never splits over two lines.
function roughly(length: number): string {
  if (length < hour) return `${Math.max(1, Math.round(length / minute))}\u00a0min`;
  if (length < day) return `${Math.round(length / hour)}\u00a0h`;
  const days = Math.round(length / day);
  return days === 1 ? '1\u00a0day' : `${days}\u00a0days`;
}

/** "in 14 h" */
export const untilWords = (at: number, now: number): string => (at - now < minute ? 'in a moment' : `in\u00a0${roughly(at - now)}`);

/** "3 h ago" */
export const agoWords = (at: number, now: number): string => (now - at < minute ? 'just now' : `${roughly(now - at)} ago`);

/** How long something took: "42 s", "4 min", "1 h 12 min". */
export function lengthWords(length: number): string {
  const seconds = Math.max(0, Math.round(length / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  const hours = Math.floor(minutes / 60);
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

const runStates: Record<TaskRunState, string> = {
  running: 'Running',
  waiting: 'Needs you',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  skipped: 'Skipped',
};

export const runStateWords = (state: TaskRunState): string => runStates[state];

/** What the newest run is doing, or how it ended: "Running for 4 min", "Failed 3 h ago". */
export function latestRunWords(run: TaskRun | undefined, now: number): string {
  if (!run) return 'Not run yet';
  if (run.state === 'waiting') return 'Needs you';
  if (run.state === 'running') return `Running for ${lengthWords(now - run.startedAt)}`;
  return `${runStates[run.state]} ${agoWords(run.endedAt ?? run.startedAt, now)}`;
}

/** A one-time task whose time is over: switching it on again would do nothing. */
export const isFinished = (task: ScheduledTask, now: number): boolean => (
  task.schedule.kind === 'once' && task.nextRunAt === undefined && task.schedule.at <= now
);

/** The short form for the list: "in 14 h", "Off" or "Finished". */
export function nextRunShort(task: ScheduledTask, now: number): string {
  if (isFinished(task, now)) return 'Finished';
  if (!task.enabled) return 'Off';
  return task.nextRunAt === undefined ? '' : `Next ${untilWords(task.nextRunAt, now)}`;
}

/** The long form: "Next run tomorrow at 09:00, in 14 h". */
export function nextRunLong(task: ScheduledTask, now: number): string {
  if (isFinished(task, now)) return 'Its time has passed, so it will not run again.';
  if (!task.enabled) return 'Off, so it does not start by itself.';
  if (task.nextRunAt === undefined) return 'No next run.';
  return `Next run ${momentWords(task.nextRunAt, now)}, ${untilWords(task.nextRunAt, now)}`;
}
