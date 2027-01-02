/** The runs of a task that are over, newest first. A run with a chat opens it. */
import { Show, type JSX } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { TaskRun } from '@engine/scheduler/types';
import { AnimatedList } from '../../motion';
import { capitalized, lengthWords, momentWords, runStateWords } from './format';
import { RunMark } from './RunMark';
import { openRunChat } from './openRunChat';
import { clock } from './state';

export function TaskRuns(props: { runs: readonly TaskRun[] }): JSX.Element {
  return (
    <AnimatedList class="sch-runs" each={props.runs} key={run => run.id}>
      {run => <RunRow run={run()} />}
    </AnimatedList>
  );
}

function RunRow(props: { run: TaskRun }): JSX.Element {
  const length = () => {
    const { endedAt, startedAt, state } = props.run;
    return endedAt === undefined || state === 'skipped' ? '' : lengthWords(endedAt - startedAt);
  };
  const open = () => {
    if (props.run.chatId) openRunChat(props.run.chatId);
  };
  return (
    <Dynamic
      component={props.run.chatId ? 'button' : 'div'}
      type={props.run.chatId ? 'button' : undefined}
      class="sch-run"
      title={props.run.chatId ? 'Open chat' : undefined}
      onClick={open}
    >
      <RunMark state={props.run.state} />
      <span class="sch-run-state">
        <span>{runStateWords(props.run.state)}</span>
        <Show when={props.run.late}>
          <span class="sch-run-tag">Ran late</span>
        </Show>
        <Show when={props.run.manual}>
          <span class="sch-run-tag">Started by you</span>
        </Show>
      </span>
      <span class="sch-run-time">{capitalized(momentWords(props.run.startedAt, clock()))}</span>
      <Show when={props.run.note}>
        <span class="sch-run-note" title={props.run.note}>{props.run.note}</span>
      </Show>
      <span class="sch-run-length">{length()}</span>
    </Dynamic>
  );
}
