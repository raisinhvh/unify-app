/**
 * Scheduler: tasks an agent starts by itself at set times.
 *
 *   the tasks | the open task, or the form
 *
 * The layout follows the width of the screen itself, not of the window, because the chat panel can sit beside it. In a
 * narrow one the page covers the list and the button in the header leads back to it.
 */
import { createEffect, createSignal, Match, on, onCleanup, onMount, Show, Switch, type JSX } from 'solid-js';
import { Button, IconButton } from '../../components';
import { Notice } from '../../components/Notice';
import { Arrive } from '../../motion';
import { closeApp } from '../apps/state';
import {
  findTask,
  formOf,
  keepTime,
  notice,
  openKey,
  openScheduler,
  pageOpen,
  schedulerStore,
  setNotice,
  setPageOpen,
  startNewTask,
} from './state';
import { TaskDetails } from './TaskDetails';
import { TaskEditor } from './TaskEditor';
import { TaskList } from './TaskList';
import './scheduler.css';

const narrowBelow = 760;

export function SchedulerScreen(): JSX.Element {
  const [narrow, setNarrow] = createSignal(false);
  let screen!: HTMLDivElement;

  onMount(() => void openScheduler());
  keepTime();

  const observe = (element: HTMLDivElement) => {
    screen = element;
    const measure = () => {
      const width = element.clientWidth;
      if (width) setNarrow(width < narrowBelow);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    onMount(measure);
    onCleanup(() => observer.disconnect());
  };

  const hasTasks = () => schedulerStore.tasks.length > 0;
  const pageCovers = () => narrow() && pageOpen() && !!openKey();
  const shownKey = () => (!narrow() || pageOpen() ? openKey() : undefined);

  // The clicked row or button is gone when the page takes the place of the list, and the other way round.
  createEffect(on(pageCovers, covers => {
    queueMicrotask(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      screen.querySelector<HTMLElement>(covers ? '.sch-back' : '.sch-row-name')?.focus({ preventScroll: true });
    });
  }, { defer: true }));

  return (
    <div ref={observe} class="scheduler" classList={{ narrow: narrow() }}>
      <header class="sch-header">
        <div class="sch-header-title">
          <Show
            when={pageCovers() && hasTasks()}
            fallback={<IconButton icon="chevronRight" label="All apps" class="sch-back" onClick={closeApp} />}
          >
            <IconButton icon="chevronRight" label="All tasks" class="sch-back" onClick={() => setPageOpen(false)} />
          </Show>
          <h1 class="type-title">Scheduler</h1>
        </div>
        <Show when={hasTasks() && !pageCovers()}>
          <Button variant="primary" onClick={startNewTask}>New task</Button>
        </Show>
      </header>
      <Notice notice={notice()} onDismiss={() => setNotice(undefined)} />
      <Switch>
        <Match when={schedulerStore.status === 'loading'}>
          <p class="sch-state sch-loading" role="status">Loading tasks</p>
        </Match>
        <Match when={schedulerStore.status === 'failed'}>
          <Arrive class="sch-state" role="alert" fromY={4}>
            <p>{schedulerStore.problem}</p>
            <Button variant="secondary" onClick={() => void openScheduler()}>Try again</Button>
          </Arrive>
        </Match>
        <Match when={!openKey()}>
          <Arrive class="sch-state" fromY={4}>
            <p>Give an agent a task and the times it should start by itself.</p>
            <Button variant="primary" onClick={startNewTask}>New task</Button>
          </Arrive>
        </Match>
        <Match when={true}>
          <div class="sch-work">
            <Show when={hasTasks() && !pageCovers()}>
              <TaskList selected={narrow() ? undefined : openKey()} />
            </Show>
            <Show when={shownKey()} keyed>
              {key => <TaskPage pageKey={key} />}
            </Show>
          </div>
        </Match>
      </Switch>
    </div>
  );
}

/** The form when one is open for this key, the task's details otherwise. */
function TaskPage(props: { pageKey: string }): JSX.Element {
  const task = () => findTask(props.pageKey);
  return (
    <main class="sch-page">
      <Show
        when={formOf(props.pageKey)}
        fallback={<Show when={task()}>{shown => <TaskDetails task={shown()} />}</Show>}
      >
        {form => <TaskEditor formKey={props.pageKey} form={form()} task={task()} />}
      </Show>
    </main>
  );
}

export default SchedulerScreen;
