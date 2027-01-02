/** The form for a new or an existing task. What is typed lives in state.ts, so leaving the page loses nothing. */
import { createSignal, onMount, Show, type JSX } from 'solid-js';
import type { ScheduledTask, TaskAccess, TaskBackground } from '@engine/scheduler/types';
import { Button, Icon, ModelPicker } from '../../components';
import { Arrive, Collapse } from '../../motion';
import { ProjectPicker } from '../chats/ProjectPicker';
import { isNoFolder, noFolderProject, shortPath } from '../chats/projects';
import { Choices, type Choice } from './Choices';
import { NextRunLine, ScheduleFields } from './ScheduleFields';
import { changeForm, clock, closeForm, formProblems, saveForm, type TaskForm } from './state';
import '../chats/projectSwitch.css';

interface TaskEditorProps {
  formKey: string;
  form: TaskForm;
  /** Missing while making a new task. */
  task?: ScheduledTask;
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

export function TaskEditor(props: TaskEditorProps): JSX.Element {
  const change = (changes: Partial<TaskForm>) => changeForm(props.formKey, changes);
  const problems = () => formProblems(props.form, clock());
  const shownProblem = (field: 'name' | 'prompt') => (props.form.tried ? problems()[field] : undefined);
  let formElement!: HTMLFormElement;
  let nameInput!: HTMLInputElement;

  onMount(() => {
    if (!props.form.name) nameInput.focus({ preventScroll: true });
  });

  const submit = async (event: Event) => {
    event.preventDefault();
    if (await saveForm(props.formKey)) return;
    formElement.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  };

  return (
    <Arrive class="sch-editor-page" fromY={4}>
      <form ref={formElement} class="sch-editor" noValidate onSubmit={event => void submit(event)}>
        <div class="sch-page-scroll">
          <div class="sch-form">
            <h2 class="type-title">{props.task ? 'Edit task' : 'New task'}</h2>

            <div class="sch-field">
              <label class="sch-label" for="sch-name">Name</label>
              <input
                ref={nameInput}
                id="sch-name"
                class="sch-input"
                type="text"
                maxLength={100}
                autocomplete="off"
                value={props.form.name}
                aria-invalid={!!shownProblem('name')}
                aria-describedby="sch-name-problem"
                onInput={event => change({ name: event.currentTarget.value })}
              />
              <Problem id="sch-name-problem" text={shownProblem('name')} />
            </div>

            <div class="sch-field">
              <label class="sch-label" for="sch-prompt">Instructions</label>
              <textarea
                id="sch-prompt"
                class="sch-input"
                rows={7}
                placeholder="What should the agent do each time?"
                value={props.form.prompt}
                aria-invalid={!!shownProblem('prompt')}
                aria-describedby="sch-prompt-problem"
                onInput={event => change({ prompt: event.currentTarget.value })}
              />
              <Problem id="sch-prompt-problem" text={shownProblem('prompt')} />
            </div>

            <div class="sch-pair">
              <div class="sch-field">
                <span class="sch-label">Project</span>
                <ProjectField form={props.form} change={change} />
              </div>
              <div class="sch-field">
                <span class="sch-label">Model</span>
                <ModelPicker
                  class="sch-model"
                  variant="regular"
                  value={props.form.model}
                  noneLabel="Currently selected model"
                  title="Model"
                  onChange={model => change({ model })}
                />
              </div>
            </div>

            <div class="sch-field" role="group" aria-label="When it runs">
              <span class="sch-label">When</span>
              <ScheduleFields form={props.form} change={change} invalid={props.form.tried && !!problems().schedule} />
              <NextRunLine form={props.form} task={props.task} problem={problems().schedule} />
            </div>

            <Choices
              name="sch-background"
              label="When Unify's window is closed"
              value={props.form.background}
              choices={backgrounds}
              onChange={background => change({ background })}
            />
            <div>
              <Choices
                name="sch-access"
                label="When the agent needs approval"
                value={props.form.access}
                choices={accesses}
                onChange={access => change({ access })}
              />
              <Collapse open={props.form.access === 'full'}>
                <p class="sch-warning" role="status">
                  It can change or delete files and use the network while you are away. Choose this only for instructions
                  you trust.
                </p>
              </Collapse>
            </div>
          </div>
        </div>

        <footer class="sch-form-footer">
          <div class="sch-form-footer-inner">
            <p class="sch-form-problem" role="alert">{props.form.problem}</p>
            <Button variant="text" class="sch-cancel" onClick={() => closeForm(props.formKey)}>Cancel</Button>
            <Button variant="primary" type="submit" disabled={props.form.saving}>
              {props.form.saving ? 'Saving' : props.task ? 'Save' : 'Create task'}
            </Button>
          </div>
        </footer>
      </form>
    </Arrive>
  );
}

function Problem(props: { id: string; text: string | undefined }): JSX.Element {
  return (
    <Show when={props.text}>
      <Arrive fromY={-3}>
        <p id={props.id} class="sch-problem">{props.text}</p>
      </Arrive>
    </Show>
  );
}

interface ProjectFieldProps {
  form: TaskForm;
  change: (changes: Partial<TaskForm>) => void;
}

function ProjectField(props: ProjectFieldProps): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
  return (
    <>
      <button
        ref={setAnchor}
        type="button"
        class="project-switch sch-project"
        classList={{ open: open() }}
        title={props.form.project?.path}
        aria-label={`Project: ${props.form.project?.name ?? 'No project'}`}
        aria-haspopup="dialog"
        aria-expanded={open()}
        onClick={() => setOpen(!open())}
      >
        <Icon name="folder" size={14} />
        <span class="project-switch-name">{props.form.project?.name ?? 'No project'}</span>
        <Show when={props.form.project}>
          {project => <span class="project-switch-path type-caption">{shortPath(project().path)}</span>}
        </Show>
        <Icon name="chevron" size={14} class="project-switch-chevron" />
      </button>
      <ProjectPicker
        anchor={anchor()}
        open={open()}
        onClose={() => setOpen(false)}
        selected={props.form.project ?? noFolderProject}
        onSelect={project => props.change({
          project: isNoFolder(project) ? undefined : { name: project.name, path: project.path },
        })}
      />
    </>
  );
}
