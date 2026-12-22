/**
 * A check's state as a shape as well as a colour. Local glyphs on the 16px grid of components/icons.ts, which has
 * no pause, warning or shield.
 */
import { Match, Switch, type JSX } from 'solid-js';
import type { CheckOutcome, CheckState } from '@engine/checks/types';

export type StateIconKind = CheckState | CheckOutcome;

export function StateIcon(props: { kind: StateIconKind; size?: number }): JSX.Element {
  const size = () => props.size ?? 14;
  return (
    <span class={`ck-glyph ck-tone-${props.kind}`} aria-hidden="true">
      <svg
        width={size()}
        height={size()}
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <Switch>
          <Match when={props.kind === 'passed'}>
            <path d="M13.3 4.3L6 11.6L2.7 8.3" />
          </Match>
          <Match when={props.kind === 'fixed'}>
            <path d="M10.5 5L5 10.5L2 7.5M14 5L8.6 10.4" />
          </Match>
          <Match when={props.kind === 'failed'}>
            <path d="M12 4L4 12M4 4L12 12" />
          </Match>
          <Match when={props.kind === 'timedOut' || props.kind === 'idle'}>
            <circle cx="8" cy="8" r="5.5" />
            <path d="M8 5V8L10 9.3" />
          </Match>
          <Match when={props.kind === 'running'}>
            <circle class="ck-pulse" cx="8" cy="8" r="3.5" fill="currentColor" stroke="none" />
          </Match>
          <Match when={props.kind === 'paused'}>
            <path d="M5.8 4V12M10.2 4V12" />
          </Match>
          <Match when={props.kind === 'off' || props.kind === 'cancelled'}>
            <circle cx="8" cy="8" r="5.5" />
            <path d="M4.2 11.8L11.8 4.2" />
          </Match>
          <Match when={props.kind === 'skipped'}>
            <path d="M3.5 4.5L7.5 8L3.5 11.5M8.5 4.5L12.5 8L8.5 11.5" />
          </Match>
          <Match when={props.kind === 'needsApproval'}>
            <path d="M8 1.8L13.2 3.8V7.6C13.2 11 11 13.2 8 14.3C5 13.2 2.8 11 2.8 7.6V3.8L8 1.8Z" />
            <path d="M8 5.3V8.4M8 10.7V10.8" />
          </Match>
          <Match when={props.kind === 'invalid'}>
            <path d="M8 2.4L14.2 13.2H1.8L8 2.4Z" />
            <path d="M8 6.5V9.3M8 11.4V11.5" />
          </Match>
        </Switch>
      </svg>
    </span>
  );
}
