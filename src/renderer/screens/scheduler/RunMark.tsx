/** A run's state as a shape as well as a colour, on the 16px grid of components/icons.ts. */
import { Match, Switch, type JSX } from 'solid-js';
import type { TaskRunState } from '@engine/scheduler/types';

export function RunMark(props: { state: TaskRunState }): JSX.Element {
  return (
    <span class={`sch-mark sch-mark-${props.state}`} aria-hidden="true">
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <Switch>
          <Match when={props.state === 'running'}>
            <circle class="sch-pulse" cx="8" cy="8" r="3.5" fill="currentColor" stroke="none" />
          </Match>
          <Match when={props.state === 'waiting'}>
            <circle cx="8" cy="8" r="6" />
            <path d="M8 4.9V8.4M8 10.9V11" />
          </Match>
          <Match when={props.state === 'done'}>
            <path d="M13.3 4.3L6 11.6L2.7 8.3" />
          </Match>
          <Match when={props.state === 'failed'}>
            <path d="M12 4L4 12M4 4L12 12" />
          </Match>
          <Match when={props.state === 'stopped'}>
            <circle cx="8" cy="8" r="5.5" />
            <path d="M4.2 11.8L11.8 4.2" />
          </Match>
          <Match when={props.state === 'skipped'}>
            <path d="M3.5 4.5L7.5 8L3.5 11.5M8.5 4.5L12.5 8L8.5 11.5" />
          </Match>
        </Switch>
      </svg>
    </span>
  );
}
