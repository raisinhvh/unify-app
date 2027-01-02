/** The "When" part of the form, made for a thumb: the phone's own date and time pickers and large day buttons. */
import { For, Match, Switch, type JSX } from 'solid-js';
import { MIN_INTERVAL_MINUTES, type IntervalUnit, type TaskSchedule } from '@engine/scheduler/types';
import { Button } from '../../../../renderer/components';
import { Arrive } from '../../../../renderer/motion';
import { Segmented, type SegmentedOption } from '../../../../renderer/screens/knowledge/Segmented';
import {
  everyDay,
  longDay,
  sameDays,
  shortDay,
  weekOrder,
  workDays,
} from '../../../../renderer/screens/scheduler/format';
import type { TaskForm } from '../../../../renderer/screens/scheduler/state';

interface WhenFieldsProps {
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
  { value: 'minutes', label: 'Minutes' },
  { value: 'hours', label: 'Hours' },
];

export function WhenFields(props: WhenFieldsProps): JSX.Element {
  return (
    <>
      <Segmented
        class="phone-scheduler-segmented"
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

function OnceFields(props: WhenFieldsProps): JSX.Element {
  return (
    <Arrive class="phone-scheduler-once" fromY={3}>
      <input
        class="text-field"
        type="date"
        aria-label="Date"
        aria-invalid={props.invalid}
        value={props.form.onceDate}
        onInput={event => props.change({ onceDate: event.currentTarget.value })}
      />
      <input
        class="text-field"
        type="time"
        aria-label="Time"
        aria-invalid={props.invalid}
        value={props.form.onceTime}
        onInput={event => props.change({ onceTime: event.currentTarget.value })}
      />
    </Arrive>
  );
}

function IntervalFields(props: WhenFieldsProps): JSX.Element {
  return (
    <Arrive class="phone-scheduler-interval" fromY={3}>
      <input
        class="text-field"
        type="number"
        inputmode="numeric"
        step={1}
        min={props.form.unit === 'minutes' ? MIN_INTERVAL_MINUTES : 1}
        aria-label="Time between runs"
        aria-invalid={props.invalid}
        value={props.form.every}
        onInput={event => props.change({ every: event.currentTarget.value })}
      />
      <Segmented
        class="phone-scheduler-segmented"
        label="Minutes or hours"
        value={props.form.unit}
        options={units}
        onChange={unit => props.change({ unit })}
      />
    </Arrive>
  );
}

function WeeklyFields(props: WhenFieldsProps): JSX.Element {
  const toggleDay = (weekday: number) => {
    const { days } = props.form;
    props.change({
      days: days.includes(weekday) ? days.filter(item => item !== weekday) : [...days, weekday],
    });
  };
  const quickPick = (label: string, days: readonly number[]) => (
    <Button
      variant="ghost"
      class="phone-scheduler-quick-pick"
      aria-pressed={sameDays(props.form.days, days)}
      onClick={() => props.change({ days: [...days] })}
    >
      {label}
    </Button>
  );
  return (
    <Arrive class="phone-scheduler-week" fromY={3}>
      <div class="phone-scheduler-days" role="group" aria-label="Days">
        <For each={weekOrder}>
          {(weekday, index) => (
            <button
              type="button"
              class="phone-scheduler-day"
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
      <div class="phone-scheduler-day-time">
        <input
          class="text-field"
          type="time"
          aria-label="Time"
          aria-invalid={props.invalid && !props.form.time}
          value={props.form.time}
          onInput={event => props.change({ time: event.currentTarget.value })}
        />
        <span class="phone-scheduler-quick">
          {quickPick('Every day', everyDay)}
          {quickPick('Weekdays', workDays)}
        </span>
      </div>
    </Arrive>
  );
}
