/** The "When" part of the form: one of three kinds of schedule, and the line that says when it would run next. */
import { For, Match, Switch, type JSX } from 'solid-js';
import { nextRun } from '@engine/scheduler/schedule';
import { MIN_INTERVAL_MINUTES, type IntervalUnit, type ScheduledTask, type TaskSchedule } from '@engine/scheduler/types';
import { Button, Select } from '../../components';
import { Arrive } from '../../motion';
import { Segmented, type SegmentedOption } from '../knowledge/Segmented';
import {
  everyDay,
  longDay,
  momentWords,
  sameDays,
  sameSchedule,
  shortDay,
  untilWords,
  weekOrder,
  workDays,
} from './format';
import { clock, formSchedule, type TaskForm } from './state';

interface ScheduleFieldsProps {
  form: TaskForm;
  change: (changes: Partial<TaskForm>) => void;
  /** Mark the fields, because saving failed on them. */
  invalid: boolean;
}

const kinds: SegmentedOption<TaskSchedule['kind']>[] = [
  { value: 'once', label: 'Once' },
  { value: 'interval', label: 'Every' },
  { value: 'weekly', label: 'On days' },
];

const units: SegmentedOption<IntervalUnit>[] = [
  { value: 'minutes', label: 'minutes' },
  { value: 'hours', label: 'hours' },
];

export function ScheduleFields(props: ScheduleFieldsProps): JSX.Element {
  return (
    <>
      <Segmented
        class="sch-segmented"
        label="How it repeats"
        value={props.form.kind}
        options={kinds}
        onChange={kind => props.change({ kind })}
      />
      <Switch>
        <Match when={props.form.kind === 'once'}>
          <OnceFields {...props} />
        </Match>
        <Match when={props.form.kind === 'interval'}>
          <IntervalFields {...props} />
        </Match>
        <Match when={props.form.kind === 'weekly'}>
          <WeeklyFields {...props} />
        </Match>
      </Switch>
    </>
  );
}

function OnceFields(props: ScheduleFieldsProps): JSX.Element {
  return (
    <Arrive class="sch-when" fromY={3}>
      <input
        class="sch-input sch-date"
        type="date"
        aria-label="Date"
        aria-invalid={props.invalid}
        value={props.form.onceDate}
        onInput={event => props.change({ onceDate: event.currentTarget.value })}
      />
      <span class="sch-word">at</span>
      <input
        class="sch-input sch-time"
        type="time"
        aria-label="Time"
        aria-invalid={props.invalid}
        value={props.form.onceTime}
        onInput={event => props.change({ onceTime: event.currentTarget.value })}
      />
    </Arrive>
  );
}

function IntervalFields(props: ScheduleFieldsProps): JSX.Element {
  return (
    <Arrive class="sch-when" fromY={3}>
      <input
        class="sch-input sch-number"
        type="number"
        step={1}
        min={props.form.unit === 'minutes' ? MIN_INTERVAL_MINUTES : 1}
        aria-label="Time between runs"
        aria-invalid={props.invalid}
        value={props.form.every}
        onInput={event => props.change({ every: event.currentTarget.value })}
      />
      <Select
        class="sch-unit"
        title="Minutes or hours"
        value={props.form.unit}
        options={units}
        onChange={unit => props.change({ unit: unit as IntervalUnit })}
      />
    </Arrive>
  );
}

function WeeklyFields(props: ScheduleFieldsProps): JSX.Element {
  const toggleDay = (weekday: number) => {
    const { days } = props.form;
    props.change({
      days: days.includes(weekday) ? days.filter(item => item !== weekday) : [...days, weekday],
    });
  };
  const quickPick = (label: string, days: readonly number[]) => (
    <Button
      variant="ghost"
      class="sch-quick-pick"
      aria-pressed={sameDays(props.form.days, days)}
      onClick={() => props.change({ days: [...days] })}
    >
      {label}
    </Button>
  );
  return (
    <Arrive class="sch-week" fromY={3}>
      <div class="sch-days" role="group" aria-label="Days">
        <For each={weekOrder}>
          {(weekday, index) => (
            <button
              type="button"
              class="sch-day"
              aria-label={longDay(weekday)}
              aria-pressed={props.form.days.includes(weekday)}
              // A failed save moves the focus to the first field marked like this.
              aria-invalid={index() === 0 && props.invalid && !props.form.days.length}
              onClick={() => toggleDay(weekday)}
            >
              {shortDay(weekday)}
            </button>
          )}
        </For>
      </div>
      <div class="sch-when">
        <span class="sch-word">at</span>
        <input
          class="sch-input sch-time"
          type="time"
          aria-label="Time"
          aria-invalid={props.invalid && !props.form.time}
          value={props.form.time}
          onInput={event => props.change({ time: event.currentTarget.value })}
        />
        <span class="sch-quick">
          {quickPick('Every day', everyDay)}
          {quickPick('Weekdays', workDays)}
        </span>
      </div>
    </Arrive>
  );
}

interface NextRunLineProps {
  form: TaskForm;
  task?: ScheduledTask;
  problem: string | undefined;
}

/** When it would run next with what is in the form, or why it cannot. */
export function NextRunLine(props: NextRunLineProps): JSX.Element {
  const words = () => {
    if (props.problem) return props.problem;
    const now = clock();
    const schedule = formSchedule(props.form);
    // An interval counts from when it was set, so only an unchanged one keeps the engine's next run.
    const known = props.task && sameSchedule(schedule, props.task.schedule) ? props.task.nextRunAt : undefined;
    const at = known ?? nextRun(schedule, now, now);
    if (at === undefined) return '';
    const moment = `${momentWords(at, now)}, ${untilWords(at, now)}`;
    return props.task && !props.task.enabled ? `The task is off. Once on, it runs ${moment}` : `Next run ${moment}`;
  };
  return (
    <p class="sch-next" classList={{ invalid: props.form.tried && !!props.problem }} aria-live="polite">{words()}</p>
  );
}
