/** One task: when it runs, what it is doing now, what it was told and how earlier runs went. */
import { createMemo, createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import { isActiveRun, type ScheduledTask, type TaskRun } from '@engine/scheduler/types';
import { Button, Icon, IconButton, Toggle } from '../../../../renderer/components';
import { AnimatedList, Collapse } from '../../../../renderer/motion';
import {
  agoWords,
  capitalized,
  lengthWords,
  momentWords,
  nextRunLong,
  runStateWords,
  scheduleWords,
} from '../../../../renderer/screens/scheduler/format';
import { RunMark } from '../../../../renderer/screens/scheduler/RunMark';
import { clock, runTask, setNotice, stopTask, toggleTask } from '../../../../renderer/screens/scheduler/state';
import { isOnline } from '../../../bridge/connection';
import { openChat } from '../../../nav';
import { ConnectionBanner } from '../../../ui/ConnectionBanner';
import { rowPress } from '../../../ui/press';
import { Sheet } from '../../../ui/Sheet';
import { modelName } from './pickers';
import { SchedulerNotice } from './SchedulerNotice';

interface TaskPageProps {
  task: ScheduledTask;
  onClose: () => void;
  onEdit: () => void;
  onDelete: (id: string) => Promise<void>;
}

export function TaskPage(props: TaskPageProps): JSX.Element {
  const [confirming, setConfirming] = createSignal(false);
  /** Between a tap and the PC's answer, so that it is sent once. */
  const [busy, setBusy] = createSignal(false);

  const activeRun = () => props.task.runs.find(isActiveRun);
  const earlierRuns = () => props.task.runs.filter(run => !isActiveRun(run));
  /** The run to look at first: the one that is going, or the last one when it failed. */
  const currentRun = () => {
    const latest = props.task.runs[0];
    return activeRun() ?? (latest?.state === 'failed' ? latest : undefined);
  };
  /** Keeps the last one while its section closes. */
  const shownRun = createMemo<TaskRun | undefined>(previous => currentRun() ?? previous);

  const once = async (run: () => Promise<unknown>) => {
    if (busy()) return;
    setNotice(undefined);
    setBusy(true);
    await run();
    setBusy(false);
  };
  const deleteIt = () => once(async () => {
    await props.onDelete(props.task.id);
    setConfirming(false);
  });

  return (
    <div class="chat-screen phone-scheduler">
      <header class="chat-header">
        <IconButton icon="chevron" label="Back" class="chat-back phone-scheduler-tap" onClick={() => props.onClose()} />
        <div class="chat-header-text">
          <h1 class="chat-title">Task</h1>
        </div>
        <Button variant="text" class="phone-scheduler-header-action" onClick={() => props.onEdit()}>Edit</Button>
      </header>
      <ConnectionBanner compact />
      <SchedulerNotice />
      <div class="chat-body phone-scheduler-scroll phone-scheduler-page">
        <h2 class="phone-scheduler-title">{props.task.name}</h2>
        <p class="phone-scheduler-when">{scheduleWords(props.task.schedule, clock())}</p>
        <p class="phone-scheduler-soft">{nextRunLong(props.task, clock())}</p>

        <div class="phone-scheduler-switch-line">
          <span>Run on its schedule</span>
          <span class="phone-scheduler-switch">
            <Toggle
              checked={props.task.enabled}
              label="Run on its schedule"
              disabled={!isOnline()}
              onChange={enabled => void toggleTask(props.task.id, enabled)}
            />
          </span>
        </div>

        <Collapse open={!!currentRun()}>
          <Show when={shownRun()}>
            {run => <CurrentRun run={run()} />}
          </Show>
        </Collapse>

        <Show
          when={activeRun()}
          fallback={(
            <Button
              variant="primary"
              class="wide-button"
              disabled={busy() || !isOnline()}
              onClick={() => void once(() => runTask(props.task.id))}
            >
              Run now
            </Button>
          )}
        >
          <Button
            variant="secondary"
            icon="stop"
            class="wide-button"
            disabled={busy() || !isOnline()}
            onClick={() => void once(() => stopTask(props.task.id))}
          >
            Stop
          </Button>
        </Show>

        <section class="phone-scheduler-section">
          <h3>Instructions</h3>
          <Instructions text={props.task.prompt} />
        </section>

        <section class="phone-scheduler-section">
          <h3>Setup</h3>
          <dl class="phone-scheduler-facts">
            <dt>Project</dt>
            <dd>{props.task.project?.name ?? 'No project'}</dd>
            <dt>Model</dt>
            <dd>{props.task.model ? modelName(props.task.model) : 'The one selected when it runs'}</dd>
            <dt>Window closed</dt>
            <dd>{props.task.background === 'tray' ? 'Keeps running in the tray' : 'Only runs while open'}</dd>
            <dt>Approval</dt>
            <dd>
              {props.task.access === 'ask'
                ? 'Waits and notifies you'
                : 'Full access, runs any command without asking'}
            </dd>
          </dl>
        </section>

        <section class="phone-scheduler-section">
          <h3>Earlier runs</h3>
          <Show when={earlierRuns().length} fallback={<p class="phone-scheduler-soft">None yet.</p>}>
            <AnimatedList class="phone-scheduler-runs" each={earlierRuns()} key={run => run.id}>
              {run => <RunRow run={run()} />}
            </AnimatedList>
          </Show>
        </section>

        <Button
          variant="text"
          class="phone-scheduler-delete"
          disabled={busy() || !isOnline()}
          onClick={() => setConfirming(true)}
        >
          Delete task
        </Button>
      </div>

      <Sheet open={confirming()} onClose={() => setConfirming(false)} bare class="phone-scheduler-sheet">
        <div class="confirm-body">
          <div class="confirm-title">Delete this task?</div>
          <p class="confirm-text">It will not run again. The chats of its runs stay.</p>
        </div>
        <button
          type="button"
          class="group-card cancel-card danger"
          disabled={busy() || !isOnline()}
          onClick={() => void deleteIt()}
        >
          Delete task
        </button>
        <button type="button" class="group-card cancel-card" onClick={() => setConfirming(false)}>
          Keep it
        </button>
      </Sheet>
    </div>
  );
}

function CurrentRun(props: { run: TaskRun }): JSX.Element {
  const words = () => {
    switch (props.run.state) {
      case 'waiting':
        return 'Waiting for you';
      case 'running':
        return `Running for ${lengthWords(clock() - props.run.startedAt)}`;
      default:
        return `${runStateWords(props.run.state)} ${agoWords(props.run.endedAt ?? props.run.startedAt, clock())}`;
    }
  };
  return (
    <section class="phone-scheduler-now" data-state={props.run.state}>
      <RunMark state={props.run.state} />
      <div class="phone-scheduler-now-text">
        <p class="phone-scheduler-now-state" role="status">{words()}</p>
        <Show when={props.run.note}>
          <p class="phone-scheduler-now-note">{props.run.note}</p>
        </Show>
      </div>
      <Show when={props.run.chatId}>
        {chatId => (
          <Button
            variant={props.run.state === 'waiting' ? 'primary' : 'secondary'}
            class="phone-scheduler-chat"
            onClick={() => openChat(chatId())}
          >
            Open chat
          </Button>
        )}
      </Show>
    </section>
  );
}

function RunRow(props: { run: TaskRun }): JSX.Element {
  const length = () => {
    const { endedAt, startedAt, state } = props.run;
    return endedAt === undefined || state === 'skipped' ? '' : lengthWords(endedAt - startedAt);
  };
  const state = () => {
    const words = runStateWords(props.run.state);
    if (props.run.manual) return `${words}, started by you`;
    return props.run.late ? `${words}, ran late` : words;
  };
  const content = (
    <>
      <RunMark state={props.run.state} />
      <span class="phone-scheduler-run-text">
        <span class="phone-scheduler-run-head">
          <span class="phone-scheduler-run-state">{state()}</span>
          <span class="phone-scheduler-run-length">{length()}</span>
        </span>
        <span class="phone-scheduler-run-time">{capitalized(momentWords(props.run.startedAt, clock()))}</span>
        <Show when={props.run.note}>
          <span class="phone-scheduler-run-note">{props.run.note}</span>
        </Show>
      </span>
      <span class="phone-scheduler-run-chevron">
        <Show when={props.run.chatId}>
          <Icon name="chevronRight" size={14} />
        </Show>
      </span>
    </>
  );
  return (
    <Dynamic
      component={props.run.chatId ? 'button' : 'div'}
      type={props.run.chatId ? 'button' : undefined}
      class="chat-list-row phone-scheduler-run"
      ref={(element: HTMLElement) => {
        if (!props.run.chatId) return;
        rowPress(element, {
          onTap: () => {
            if (props.run.chatId) openChat(props.run.chatId);
          },
        });
      }}
    >
      {content}
    </Dynamic>
  );
}

/** Long instructions are cut after a few lines until they are asked for. */
function Instructions(props: { text: string }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [cut, setCut] = createSignal(false);
  let text!: HTMLParagraphElement;
  onMount(() => {
    // The width decides how many lines there are, so it is measured again when the phone is turned.
    const observer = new ResizeObserver(() => {
      if (!open()) setCut(text.scrollHeight > text.clientHeight + 1);
    });
    observer.observe(text);
    onCleanup(() => observer.disconnect());
  });
  return (
    <>
      <p ref={text} class="phone-scheduler-instructions" classList={{ open: open() }}>{props.text}</p>
      <Show when={cut()}>
        <Button variant="ghost" class="phone-scheduler-more" aria-expanded={open()} onClick={() => setOpen(!open())}>
          {open() ? 'Show less' : 'Show all'}
        </Button>
      </Show>
    </>
  );
}
