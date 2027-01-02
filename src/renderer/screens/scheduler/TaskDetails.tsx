/** One task: when it runs, what it is doing now, what it was told and how earlier runs went. */
import { createMemo, createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js';
import { isActiveRun, type ScheduledTask, type TaskRun } from '@engine/scheduler/types';
import { Button, Toggle } from '../../components';
import { Arrive, Collapse } from '../../motion';
import { viewState } from '../../store';
import { lengthWords, nextRunLong, scheduleWords } from './format';
import { RunMark } from './RunMark';
import { openRunChat } from './openRunChat';
import { clock, deleteTask, editTask, runTask, stopTask, toggleTask } from './state';
import { TaskRuns } from './TaskRuns';

export function TaskDetails(props: { task: ScheduledTask }): JSX.Element {
  const [confirming, setConfirming] = createSignal(false);
  /** Between a click and the engine's answer, so that it is sent once. */
  const [busy, setBusy] = createSignal(false);
  let keepButton: HTMLButtonElement | undefined;
  let deleteButton: HTMLButtonElement | undefined;

  const activeRun = () => props.task.runs.find(isActiveRun);
  /** Keeps the last one while its section closes. */
  const shownRun = createMemo<TaskRun | undefined>(previous => activeRun() ?? previous);
  const earlierRuns = () => props.task.runs.filter(run => !isActiveRun(run));
  const modelName = () => {
    const id = props.task.model;
    return id ? viewState.models.find(model => model.id === id)?.name ?? id : 'The one selected when it runs';
  };

  const once = async (run: () => Promise<unknown>) => {
    if (busy()) return;
    setBusy(true);
    await run();
    setBusy(false);
  };
  const askToDelete = () => {
    setConfirming(true);
    queueMicrotask(() => keepButton?.focus());
  };
  const keep = () => {
    setConfirming(false);
    deleteButton?.focus();
  };

  return (
    <Arrive class="sch-page-scroll" fromY={4}>
      <article class="sch-details">
        <header class="sch-details-head">
          <h2 class="type-title" title={props.task.name}>{props.task.name}</h2>
          <Toggle
            checked={props.task.enabled}
            label="Run on its schedule"
            onChange={enabled => void toggleTask(props.task.id, enabled)}
          />
        </header>
        <p class="sch-details-when">{scheduleWords(props.task.schedule, clock())}</p>
        <p class="sch-details-next">{nextRunLong(props.task, clock())}</p>

        <div class="sch-actions">
          <Show
            when={activeRun()}
            fallback={(
              <Button variant="primary" disabled={busy()} onClick={() => void once(() => runTask(props.task.id))}>
                Run now
              </Button>
            )}
          >
            <Button
              variant="secondary"
              icon="stop"
              disabled={busy()}
              onClick={() => void once(() => stopTask(props.task.id))}
            >
              Stop
            </Button>
          </Show>
          <Button variant="secondary" onClick={() => editTask(props.task)}>Edit</Button>
          <Button
            ref={element => {
              deleteButton = element;
            }}
            variant="text"
            class="sch-delete"
            aria-expanded={confirming()}
            onClick={() => (confirming() ? keep() : askToDelete())}
          >
            Delete
          </Button>
        </div>
        <Collapse open={confirming()}>
          <div
            class="sch-confirm"
            role="group"
            aria-label="Delete this task?"
            onKeyDown={event => {
              if (event.key === 'Escape') keep();
            }}
          >
            <p>Delete this task? The chats of its runs stay.</p>
            <div class="sch-confirm-actions">
              <Button
                ref={element => {
                  keepButton = element;
                }}
                variant="secondary"
                onClick={keep}
              >
                Keep it
              </Button>
              <Button
                variant="secondary"
                class="sch-danger"
                disabled={busy()}
                onClick={() => void once(() => deleteTask(props.task.id))}
              >
                Delete task
              </Button>
            </div>
          </div>
        </Collapse>

        <Collapse open={!!activeRun()}>
          <Show when={shownRun()}>
            {run => (
              <section class="sch-now" data-state={run().state}>
                <RunMark state={run().state} />
                <div class="sch-now-text">
                  <p class="sch-now-state">
                    {run().state === 'waiting'
                      ? 'Waiting for you'
                      : `Running for ${lengthWords(clock() - run().startedAt)}`}
                  </p>
                  <Show when={run().note}>
                    <p class="sch-now-note">{run().note}</p>
                  </Show>
                </div>
                <Show when={run().chatId}>
                  {chatId => (
                    <Button
                      variant={run().state === 'waiting' ? 'primary' : 'secondary'}
                      onClick={() => openRunChat(chatId())}
                    >
                      Open chat
                    </Button>
                  )}
                </Show>
              </section>
            )}
          </Show>
        </Collapse>

        <section class="sch-section">
          <h3>Instructions</h3>
          <Instructions text={props.task.prompt} />
        </section>

        <section class="sch-section">
          <h3>Setup</h3>
          <dl class="sch-facts">
            <dt>Project</dt>
            <dd title={props.task.project?.path}>{props.task.project?.name ?? 'No project'}</dd>
            <dt>Model</dt>
            <dd>{modelName()}</dd>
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

        <section class="sch-section">
          <h3>Earlier runs</h3>
          <Show when={earlierRuns().length} fallback={<p class="sch-quiet">None yet.</p>}>
            <TaskRuns runs={earlierRuns()} />
          </Show>
        </section>
      </article>
    </Arrive>
  );
}

/** Long instructions are cut after a few lines until they are asked for. */
function Instructions(props: { text: string }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [cut, setCut] = createSignal(false);
  let text!: HTMLParagraphElement;
  onMount(() => {
    // The width decides how many lines there are, so it is measured again when the page is resized.
    const observer = new ResizeObserver(() => {
      if (!open()) setCut(text.scrollHeight > text.clientHeight + 1);
    });
    observer.observe(text);
    onCleanup(() => observer.disconnect());
  });
  return (
    <>
      <p ref={text} class="sch-instructions" classList={{ open: open() }}>{props.text}</p>
      <Show when={cut()}>
        <Button variant="ghost" class="sch-more" aria-expanded={open()} onClick={() => setOpen(!open())}>
          {open() ? 'Show less' : 'Show all'}
        </Button>
      </Show>
    </>
  );
}
