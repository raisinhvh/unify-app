/**
 * Scheduler on the phone: the tasks, with a task and then its form pushed over them. The state is the desktop screen's
 * own (renderer/screens/scheduler/state.ts), except for which page is open: there the next task takes the place of a
 * deleted one, here its page closes.
 */
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, type JSX } from 'solid-js';
import type { ScheduledTask } from '@engine/scheduler/types';
// Draws the run marks and the radio buttons that are shared with the desktop.
import '../../../../renderer/screens/scheduler/scheduler.css';
import {
  closeForm,
  deleteTask,
  editTask,
  findTask,
  formOf,
  keepTime,
  newTaskKey,
  openScheduler,
  schedulerStore,
  setNotice,
  startNewTask,
} from '../../../../renderer/screens/scheduler/state';
import { isOnline } from '../../../bridge/connection';
import { closeApp } from '../../../nav';
import { PushPage } from '../../../ui/Sheet';
import type { PhoneAppProps } from '../registry';
import { TaskFormPage, type ShownForm } from './TaskFormPage';
import { TaskListPage } from './TaskListPage';
import { TaskPage } from './TaskPage';
import './scheduler.css';

export default function SchedulerApp(props: PhoneAppProps): JSX.Element {
  const [openTaskId, setOpenTaskId] = createSignal<string>();
  const [formKey, setFormKey] = createSignal<string>();
  /** The task the user is deleting here, which needs no message when it goes. */
  let deleting: string | undefined;

  const openTask = (id: string) => {
    setNotice(undefined);
    setOpenTaskId(id);
  };
  const closeTask = () => {
    // Back from a task that was opened from a card in a chat returns to that chat.
    if (props.opened.itemId && props.opened.itemId === openTaskId()) closeApp();
    else setOpenTaskId(undefined);
  };
  const openNewForm = () => {
    setNotice(undefined);
    startNewTask();
    setFormKey(newTaskKey);
  };
  const openEditForm = (task: ScheduledTask) => {
    setNotice(undefined);
    editTask(task);
    setFormKey(task.id);
  };
  const removeTask = async (id: string) => {
    deleting = id;
    await deleteTask(id);
    deleting = undefined;
  };

  createEffect(on(() => props.opened, opened => {
    if (!opened.itemId) return;
    setFormKey(undefined);
    openTask(opened.itemId);
  }));

  // Deleted here or on the PC.
  createEffect(() => {
    const id = openTaskId();
    if (!id || schedulerStore.status !== 'ready' || findTask(id)) return;
    setOpenTaskId(undefined);
    if (formKey() === id) setFormKey(undefined);
    closeForm(id);
    if (deleting !== id) setNotice({ message: 'This task was deleted.' });
  });

  const refresh = () => {
    if (isOnline()) void openScheduler();
  };
  // Also runs on mount.
  createEffect(on(isOnline, refresh));
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') refresh();
  };
  onMount(() => document.addEventListener('visibilitychange', onVisibilityChange));
  onCleanup(() => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    setNotice(undefined);
  });
  keepTime();

  const openedTask = () => findTask(openTaskId() ?? '');
  const openedForm = () => formOf(formKey() ?? '');
  /** The last known ones, so a page keeps its content while it slides away. */
  const shownTask = createMemo<ScheduledTask | undefined>(previous => openedTask() ?? previous);
  const shownForm = createMemo<ShownForm | undefined>(previous => {
    const key = formKey();
    const form = openedForm();
    return key && form ? { key, form } : previous;
  });

  return (
    <>
      <TaskListPage onOpen={openTask} onNew={openNewForm} />
      {/* A back swipe on a page in here must not also close the app, which listens further out. */}
      <div onPointerDown={event => event.stopPropagation()}>
        <PushPage open={!!openedTask()} onClose={closeTask}>
          <Show when={shownTask()}>
            {task => (
              <TaskPage task={task()} onClose={closeTask} onEdit={() => openEditForm(task())} onDelete={removeTask} />
            )}
          </Show>
        </PushPage>
        <PushPage open={!!openedForm()} onClose={() => setFormKey(undefined)}>
          <Show when={shownForm()}>
            {shown => (
              <TaskFormPage
                formKey={shown().key}
                form={shown().form}
                onClose={() => setFormKey(undefined)}
              />
            )}
          </Show>
        </PushPage>
      </div>
    </>
  );
}
