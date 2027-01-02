/** The list: each task's name, when it runs next and its switch. A run that needs the user or failed gets its own line. */
import { Match, Show, Switch, type JSX } from 'solid-js';
import type { ScheduledTask } from '@engine/scheduler/types';
import { Button, Icon, IconButton, Loader, Toggle } from '../../../../renderer/components';
import { AnimatedList, Collapse } from '../../../../renderer/motion';
import { isFinished, latestRunWords, momentWords } from '../../../../renderer/screens/scheduler/format';
import { RunMark } from '../../../../renderer/screens/scheduler/RunMark';
import { clock, openScheduler, schedulerStore, toggleTask } from '../../../../renderer/screens/scheduler/state';
import { isOnline } from '../../../bridge/connection';
import { closeApp } from '../../../nav';
import { ConnectionBanner } from '../../../ui/ConnectionBanner';
import { rowPress } from '../../../ui/press';
import { SchedulerNotice } from './SchedulerNotice';

interface TaskListPageProps {
  onOpen: (id: string) => void;
  onNew: () => void;
}

export function TaskListPage(props: TaskListPageProps): JSX.Element {
  const hasTasks = () => schedulerStore.tasks.length > 0;
  return (
    <div class="chat-screen phone-scheduler">
      <header class="chat-header">
        <IconButton icon="chevron" label="Back" class="chat-back phone-scheduler-tap" onClick={closeApp} />
        <div class="chat-header-text">
          <h1 class="chat-title">Scheduler</h1>
        </div>
        <Show when={hasTasks()}>
          <Button variant="text" icon="plus" class="phone-scheduler-header-action" onClick={() => props.onNew()}>
            New
          </Button>
        </Show>
      </header>
      <ConnectionBanner compact />
      <SchedulerNotice />
      <div class="chat-body phone-scheduler-scroll phone-scheduler-list">
        <AnimatedList each={schedulerStore.tasks} key={task => task.id}>
          {task => <TaskRow task={task()} onOpen={() => props.onOpen(task().id)} />}
        </AnimatedList>
        <Show when={!hasTasks()}>
          <div class="empty-state phone-scheduler-state">
            <Switch>
              <Match when={schedulerStore.status === 'ready'}>
                <Icon name="clock" size={28} />
                <span>Give an agent a task and the times it should start by itself.</span>
                <Button variant="primary" icon="plus" class="wide-button" onClick={() => props.onNew()}>
                  New task
                </Button>
              </Match>
              <Match when={!isOnline()}>
                <span>Your tasks show up here when your PC is on.</span>
              </Match>
              <Match when={schedulerStore.status === 'failed'}>
                <span role="alert">{schedulerStore.problem}</span>
                <Button variant="secondary" class="wide-button" onClick={() => void openScheduler()}>
                  Try again
                </Button>
              </Match>
              <Match when={true}>
                <Loader id="trace" size={24} />
                <span>Loading your tasks</span>
              </Match>
            </Switch>
          </div>
        </Show>
      </div>
    </div>
  );
}

function nextWords(task: ScheduledTask): string {
  if (isFinished(task, clock())) return 'Finished';
  if (!task.enabled) return 'Off';
  return task.nextRunAt === undefined ? 'No next run' : `Runs ${momentWords(task.nextRunAt, clock())}`;
}

function TaskRow(props: { task: ScheduledTask; onOpen: () => void }): JSX.Element {
  const run = () => props.task.runs[0];
  const runMatters = () => ['running', 'waiting', 'failed'].includes(run()?.state);
  return (
    <div class="phone-scheduler-task" classList={{ off: !props.task.enabled || isFinished(props.task, clock()) }}>
      <button
        type="button"
        class="chat-list-row phone-scheduler-open"
        ref={element => rowPress(element, { onTap: () => props.onOpen() })}
      >
        <span class="row-text">
          <span class="phone-scheduler-name">{props.task.name}</span>
          <span class="phone-scheduler-next">{nextWords(props.task)}</span>
          <Collapse open={runMatters()}>
            <span class="phone-scheduler-run-line" data-state={run()?.state}>
              <Show when={run()}>
                {latest => <RunMark state={latest().state} />}
              </Show>
              <span>{latestRunWords(run(), clock())}</span>
            </span>
          </Collapse>
        </span>
      </button>
      <span class="phone-scheduler-switch">
        <Toggle
          checked={props.task.enabled}
          label={`Run ${props.task.name} on its schedule`}
          disabled={!isOnline()}
          onChange={enabled => void toggleTask(props.task.id, enabled)}
        />
      </span>
    </div>
  );
}
