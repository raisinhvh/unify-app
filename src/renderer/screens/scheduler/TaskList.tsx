/** The tasks: name, when it runs, and softer below it what the newest run is doing or how it ended. */
import { Show, type JSX } from 'solid-js';
import { isActiveRun, type ScheduledTask } from '@engine/scheduler/types';
import { Button, Toggle } from '../../components';
import { AnimatedList } from '../../motion';
import { isFinished, latestRunWords, nextRunShort, scheduleWords } from './format';
import { RunMark } from './RunMark';
import { openRunChat } from './openRunChat';
import { clock, schedulerStore, selectTask, toggleTask } from './state';

interface TaskListProps {
  /** The task on the page beside the list. */
  selected: string | undefined;
}

export function TaskList(props: TaskListProps): JSX.Element {
  return (
    <nav class="sch-list" aria-label="Scheduled tasks">
      <AnimatedList each={schedulerStore.tasks} key={task => task.id}>
        {task => <TaskRow task={task()} selected={props.selected === task().id} />}
      </AnimatedList>
    </nav>
  );
}

function TaskRow(props: { task: ScheduledTask; selected: boolean }): JSX.Element {
  const run = () => props.task.runs[0];
  const activeRun = () => {
    const latest = run();
    return latest && isActiveRun(latest) ? latest : undefined;
  };
  const waitingChat = () => (activeRun()?.state === 'waiting' ? activeRun()?.chatId : undefined);

  return (
    <div
      class="sch-row"
      classList={{
        selected: props.selected,
        active: !!activeRun(),
        off: !props.task.enabled || isFinished(props.task, clock()),
      }}
    >
      <button
        type="button"
        class="sch-row-name"
        title={props.task.name}
        aria-current={props.selected ? 'true' : undefined}
        onClick={() => selectTask(props.task.id)}
      >
        {props.task.name}
      </button>
      <span class="sch-row-toggle">
        <Toggle
          checked={props.task.enabled}
          label={`Run ${props.task.name} on its schedule`}
          onChange={enabled => void toggleTask(props.task.id, enabled)}
        />
      </span>
      <span class="sch-row-when">{scheduleWords(props.task.schedule, clock())}</span>
      <span class="sch-row-next">{nextRunShort(props.task, clock())}</span>
      <span class="sch-row-run" data-state={run()?.state}>
        <Show when={run()}>
          {latest => <RunMark state={latest().state} />}
        </Show>
        <span class="sch-cut">{latestRunWords(run(), clock())}</span>
      </span>
      <Show
        when={waitingChat()}
        fallback={<span class="sch-row-project" title={props.task.project?.path}>{props.task.project?.name}</span>}
      >
        {chatId => (
          <Button
            variant="ghost"
            class="sch-row-chat"
            aria-label={`Open the chat of ${props.task.name}`}
            onClick={() => openRunChat(chatId())}
          >
            Open chat
          </Button>
        )}
      </Show>
    </div>
  );
}
