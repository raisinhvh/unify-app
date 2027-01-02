/** The project and model lists of the form, each in a sheet. */
import { createMemo, createSignal, For, Show, type JSX } from 'solid-js';
import { Icon, ProviderGlyph } from '../../../../renderer/components';
import { modelOptions } from '../../../../renderer/screens/chats/models';
import { knownProjects, shortPath } from '../../../../renderer/screens/chats/projects';
import type { TaskForm } from '../../../../renderer/screens/scheduler/state';
import { viewState } from '../../../../renderer/store';
import { rowPress } from '../../../ui/press';
import { Sheet } from '../../../ui/Sheet';

/** From this many models on, a search field is quicker than scrolling. */
const searchFrom = 9;

const findModel = (id: string) => viewState.models.find(model => model.id === id);

export const modelName = (id: string): string => findModel(id)?.name ?? id;

/** The words for '' in TaskForm.model. */
export const followsSelection = 'Currently selected model';

interface PickerProps {
  open: boolean;
  onClose: () => void;
  form: TaskForm;
  change: (changes: Partial<TaskForm>) => void;
}

interface PickerRowProps {
  title: string;
  hint?: string;
  selected: boolean;
  disabled?: boolean;
  onPick: () => void;
}

function PickerRow(props: PickerRowProps): JSX.Element {
  return (
    <button
      type="button"
      class="group-row"
      classList={{ selected: props.selected }}
      disabled={props.disabled}
      aria-pressed={props.selected}
      ref={element => rowPress(element, {
        onTap: () => {
          if (!props.disabled) props.onPick();
        },
      })}
    >
      <span class="row-text">
        <span class="row-title">{props.title}</span>
        <Show when={props.hint}>
          <span class="row-subtitle">{props.hint}</span>
        </Show>
      </span>
      <Show when={props.selected}>
        <Icon name="check" size={16} class="row-check" />
      </Show>
    </button>
  );
}

export function ProjectSheet(props: PickerProps): JSX.Element {
  const projects = createMemo(() => {
    const known = knownProjects().map(({ name, path }) => ({ name, path }));
    const current = props.form.project;
    return current && !known.some(project => project.path === current.path) ? [{ ...current }, ...known] : known;
  });
  const pick = (project: TaskForm['project']) => {
    props.change({ project });
    props.onClose();
  };
  return (
    <Sheet open={props.open} onClose={props.onClose} title="Project" class="phone-scheduler-sheet">
      <div class="group-card">
        <PickerRow
          title="No project"
          hint="The agent works in an empty folder of its own."
          selected={!props.form.project}
          onPick={() => pick(undefined)}
        />
        <For each={projects()}>
          {project => (
            <PickerRow
              title={project.name}
              hint={shortPath(project.path)}
              selected={props.form.project?.path === project.path}
              onPick={() => pick(project)}
            />
          )}
        </For>
      </div>
    </Sheet>
  );
}

export function ModelSheet(props: PickerProps): JSX.Element {
  const [query, setQuery] = createSignal('');
  const options = createMemo(() => modelOptions());
  const matches = (...words: (string | undefined)[]) => (
    words.join(' ').toLowerCase().includes(query().trim().toLowerCase())
  );
  const ungrouped = () => options().filter(option => !option.group && matches(option.label, option.hint));
  const groups = createMemo(() => {
    const byName = new Map<string, ReturnType<typeof modelOptions>>();
    for (const option of options()) {
      if (!option.group || !matches(option.label, option.group)) continue;
      byName.set(option.group, [...byName.get(option.group) ?? [], option]);
    }
    return [...byName].map(([name, models]) => ({
      name,
      models,
      provider: findModel(models[0].value)?.provider,
    }));
  });
  const followShown = () => matches(followsSelection);
  const nothing = () => !followShown() && !ungrouped().length && !groups().length;
  const close = () => {
    setQuery('');
    props.onClose();
  };
  const pick = (model: string) => {
    props.change({ model });
    close();
  };
  return (
    <Sheet open={props.open} onClose={close} title="Model" class="phone-scheduler-sheet">
      <Show when={options().length >= searchFrom}>
        <label class="search-field phone-scheduler-search">
          <Icon name="search" size={16} />
          <input
            type="search"
            placeholder="Search models"
            autocomplete="off"
            value={query()}
            onInput={event => setQuery(event.currentTarget.value)}
          />
        </label>
      </Show>
      <Show when={followShown() || ungrouped().length}>
        <div class="group-card">
          <Show when={followShown()}>
            <PickerRow
              title={followsSelection}
              hint="The one that is selected when the task runs."
              selected={!props.form.model}
              onPick={() => pick('')}
            />
          </Show>
          <For each={ungrouped()}>
            {option => (
              <PickerRow
                title={option.label}
                hint={option.hint}
                selected={props.form.model === option.value}
                onPick={() => pick(option.value)}
              />
            )}
          </For>
        </div>
      </Show>
      <For each={groups()}>
        {group => (
          <>
            <div class="sheet-label phone-scheduler-provider">
              <Show when={group.provider}>
                {provider => <ProviderGlyph provider={provider()} size={14} />}
              </Show>
              <span>{group.name}</span>
            </div>
            <div class="group-card">
              <For each={group.models}>
                {option => {
                  const unusable = () => findModel(option.value)?.usable === false;
                  return (
                    <PickerRow
                      title={option.label}
                      hint={unusable() ? 'No account' : undefined}
                      disabled={unusable()}
                      selected={props.form.model === option.value}
                      onPick={() => pick(option.value)}
                    />
                  );
                }}
              </For>
            </div>
          </>
        )}
      </For>
      <Show when={nothing()}>
        <p class="empty-state">No model has that name.</p>
      </Show>
    </Sheet>
  );
}
