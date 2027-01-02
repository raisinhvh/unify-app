/**
 * The form for a new or an existing task. What is typed lives in the desktop's state.ts: Cancel throws it away, a back
 * swipe keeps it for the next time.
 */
import { createSignal, onCleanup, onMount, Show, type JSX } from 'solid-js';
import type { TaskAccess, TaskBackground } from '@engine/scheduler/types';
import { Button, Icon } from '../../../../renderer/components';
import { Collapse, Arrive } from '../../../../renderer/motion';
import { Choices, type Choice } from '../../../../renderer/screens/scheduler/Choices';
import { NextRunLine } from '../../../../renderer/screens/scheduler/ScheduleFields';
import {
  changeForm,
  clock,
  closeForm,
  findTask,
  formProblems,
  newTaskKey,
  saveForm,
  type TaskForm,
} from '../../../../renderer/screens/scheduler/state';
import { isOnline } from '../../../bridge/connection';
import { ConnectionBanner } from '../../../ui/ConnectionBanner';
import { followsSelection, modelName, ModelSheet, ProjectSheet } from './pickers';
import { SchedulerNotice } from './SchedulerNotice';
import { WhenFields } from './WhenFields';

export interface ShownForm {
  key: string;
  form: TaskForm;
}

interface TaskFormPageProps {
  /** newTaskKey or the id of the task. */
  formKey: string;
  form: TaskForm;
  onClose: () => void;
}

const backgrounds: Choice<TaskBackground>[] = [
  {
    value: 'tray',
    label: 'Keep running in the tray',
    hint: 'Closing the window leaves Unify in the tray, so the task still starts on time.',
  },
  {
    value: 'open',
    label: 'Only run while open',
    hint: 'The task does not start while the window is closed.',
  },
];

const accesses: Choice<TaskAccess>[] = [
  {
    value: 'ask',
    label: 'Wait and notify me',
    hint: 'The run pauses until you answer.',
  },
  {
    value: 'full',
    label: 'Full access',
    hint: 'The agent can run any command without asking you first.',
  },
];

/** A smaller difference is the browser's own bars, not a keyboard. */
const keyboardHeight = 120;

/**
 * The part of the page above the keyboard. iOS does not resize pages for it but scrolls them up, which would take Save
 * out of sight. Undefined while there is no keyboard.
 */
function roomAboveKeyboard(): () => JSX.CSSProperties | undefined {
  const [room, setRoom] = createSignal<JSX.CSSProperties>();
  onMount(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const measure = () => {
      const covered = window.innerHeight - viewport.height > keyboardHeight && viewport.scale === 1;
      setRoom(covered ? {
        top: `${viewport.offsetTop}px`,
        height: `${viewport.height}px`,
        bottom: 'auto',
      } : undefined);
    };
    measure();
    viewport.addEventListener('resize', measure);
    viewport.addEventListener('scroll', measure);
    onCleanup(() => {
      viewport.removeEventListener('resize', measure);
      viewport.removeEventListener('scroll', measure);
    });
  });
  return room;
}

export function TaskFormPage(props: TaskFormPageProps): JSX.Element {
  const [picker, setPicker] = createSignal<'project' | 'model'>();
  const room = roomAboveKeyboard();
  const task = () => findTask(props.formKey);
  const change = (changes: Partial<TaskForm>) => changeForm(props.formKey, changes);
  const problems = () => formProblems(props.form, clock());
  const shownProblem = (field: 'name' | 'prompt') => (props.form.tried ? problems()[field] : undefined);
  let formElement!: HTMLFormElement;
  let promptInput!: HTMLTextAreaElement;

  const submit = async (event: Event) => {
    event.preventDefault();
    if (!isOnline()) return;
    if (await saveForm(props.formKey)) {
      props.onClose();
      return;
    }
    const wrong = formElement.querySelector<HTMLElement>('[aria-invalid="true"]');
    wrong?.focus({ preventScroll: true });
    wrong?.scrollIntoView({ block: 'center' });
  };
  const cancel = () => {
    closeForm(props.formKey);
    props.onClose();
  };
  const openPicker = (name: 'project' | 'model') => {
    // The keyboard would cover the sheet.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setPicker(name);
  };

  return (
    <>
      <form
        ref={formElement}
        class="chat-screen phone-scheduler phone-scheduler-form"
        style={room()}
        noValidate
        onSubmit={event => void submit(event)}
      >
        <header class="chat-header phone-scheduler-form-header">
          <Button variant="text" class="phone-scheduler-header-action" onClick={cancel}>Cancel</Button>
          <h1 class="chat-title">{props.formKey === newTaskKey ? 'New task' : 'Edit task'}</h1>
          <Button
            variant="primary"
            type="submit"
            class="phone-scheduler-save"
            disabled={props.form.saving || !isOnline()}
          >
            {props.form.saving ? 'Saving' : 'Save'}
          </Button>
        </header>
        <ConnectionBanner compact />
        <SchedulerNotice />
        <Collapse open={!!props.form.problem}>
          <p class="phone-scheduler-form-problem" role="alert">{props.form.problem}</p>
        </Collapse>

        <div class="chat-body phone-scheduler-scroll phone-scheduler-fields">
          <div class="phone-scheduler-field">
            <label class="phone-scheduler-label" for="phone-scheduler-name">Name</label>
            <input
              id="phone-scheduler-name"
              class="text-field"
              type="text"
              maxLength={100}
              autocomplete="off"
              enterkeyhint="next"
              value={props.form.name}
              aria-invalid={!!shownProblem('name')}
              aria-describedby="phone-scheduler-name-problem"
              onInput={event => change({ name: event.currentTarget.value })}
              onKeyDown={event => {
                if (event.key !== 'Enter' || event.isComposing) return;
                event.preventDefault();
                promptInput.focus();
              }}
            />
            <Problem id="phone-scheduler-name-problem" text={shownProblem('name')} />
          </div>

          <div class="phone-scheduler-field">
            <label class="phone-scheduler-label" for="phone-scheduler-prompt">Instructions</label>
            <textarea
              ref={promptInput}
              id="phone-scheduler-prompt"
              class="text-field text-area"
              rows={6}
              placeholder="What should the agent do each time?"
              value={props.form.prompt}
              aria-invalid={!!shownProblem('prompt')}
              aria-describedby="phone-scheduler-prompt-problem"
              onInput={event => change({ prompt: event.currentTarget.value })}
            />
            <Problem id="phone-scheduler-prompt-problem" text={shownProblem('prompt')} />
          </div>

          <PickerField
            label="Project"
            value={props.form.project?.name ?? 'No project'}
            onOpen={() => openPicker('project')}
          />
          <PickerField
            label="Model"
            value={props.form.model ? modelName(props.form.model) : followsSelection}
            onOpen={() => openPicker('model')}
          />

          <div class="phone-scheduler-field" role="group" aria-label="When it runs">
            <span class="phone-scheduler-label">When</span>
            <WhenFields form={props.form} change={change} invalid={props.form.tried && !!problems().schedule} />
            <NextRunLine form={props.form} task={task()} problem={problems().schedule} />
          </div>

          <Choices
            name="phone-scheduler-background"
            label="When Unify's window is closed"
            value={props.form.background}
            choices={backgrounds}
            onChange={background => change({ background })}
          />
          <div>
            <Choices
              name="phone-scheduler-access"
              label="When the agent needs approval"
              value={props.form.access}
              choices={accesses}
              onChange={access => change({ access })}
            />
            <Collapse open={props.form.access === 'full'}>
              <p class="phone-scheduler-warning" role="status">
                It can change or delete files and use the network while you are away. Choose this only for instructions
                you trust.
              </p>
            </Collapse>
          </div>
        </div>
      </form>

      <ProjectSheet
        open={picker() === 'project'}
        onClose={() => setPicker(undefined)}
        form={props.form}
        change={change}
      />
      <ModelSheet
        open={picker() === 'model'}
        onClose={() => setPicker(undefined)}
        form={props.form}
        change={change}
      />
    </>
  );
}

function Problem(props: { id: string; text: string | undefined }): JSX.Element {
  return (
    <Show when={props.text}>
      <Arrive fromY={-3}>
        <p id={props.id} class="phone-scheduler-problem">{props.text}</p>
      </Arrive>
    </Show>
  );
}

function PickerField(props: { label: string; value: string; onOpen: () => void }): JSX.Element {
  return (
    <div class="phone-scheduler-field">
      <span class="phone-scheduler-label">{props.label}</span>
      <button
        type="button"
        class="text-field phone-scheduler-picker"
        aria-label={`${props.label}: ${props.value}`}
        aria-haspopup="dialog"
        onClick={() => props.onOpen()}
      >
        <span>{props.value}</span>
        <Icon name="chevron" size={16} />
      </button>
    </div>
  );
}
