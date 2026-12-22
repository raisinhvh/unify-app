/** New check / Edit check. Saving here is the user allowing the command. */
import { createSignal, onMount, Show, type JSX } from 'solid-js';
import { CHECK_LIMITS, type CheckDefinition, type CheckScope, type CheckSummary } from '@engine/checks/types';
import { Button, Icon } from '../../components';
import { Collapse } from '../../motion';
import { Segmented } from '../knowledge/Segmented';
import { saveCheck } from './adapter';
import { Entrance } from './Entrance';
import { checkName, whenText } from './format';
import { closeForm, scopeLabels, selectCheck } from './state';

const lines = (text: string): string[] => text.split('\n').map(line => line.trim()).filter(Boolean);

type Errors = Partial<Record<'name' | 'when' | 'command' | 'timeout' | 'maxFixes', string>>;

function wholeNumber(text: string, min: number, max: number): boolean {
  if (!text.trim()) return true;
  const value = Number(text);
  return Number.isInteger(value) && value >= min && value <= max;
}

function Field(props: { label: string; hint?: JSX.Element; error?: string; children: JSX.Element }): JSX.Element {
  return (
    <label class="ck-field" classList={{ invalid: !!props.error }}>
      <span class="ck-field-label">{props.label}</span>
      {props.children}
      <Show
        when={props.error}
        fallback={
          <Show when={props.hint}>
            <span class="ck-field-hint">{props.hint}</span>
          </Show>
        }
      >
        <span class="ck-field-error" role="alert">{props.error}</span>
      </Show>
    </label>
  );
}

export function CheckForm(props: { item?: CheckSummary }): JSX.Element {
  // Read once: a pushed state must not overwrite what the user is typing.
  const item = props.item;
  const original = item?.definition;
  const [name, setName] = createSignal(original?.name ?? '');
  const [description, setDescription] = createSignal(original?.description ?? '');
  const [scope, setScope] = createSignal<CheckScope>(item?.scope ?? 'project');
  const [when, setWhen] = createSignal(original?.when.join('\n') ?? '');
  const [command, setCommand] = createSignal(original?.command ?? '');
  const [cwd, setCwd] = createSignal(original?.cwd ?? '');
  const [timeout, setTimeoutText] = createSignal(original?.timeoutSeconds?.toString() ?? '');
  const [maxFixes, setMaxFixes] = createSignal(original?.maxFixes?.toString() ?? '');
  const [ignore, setIgnore] = createSignal(original?.ignore?.join('\n') ?? '');
  const [advanced, setAdvanced] = createSignal(
    !!(original?.cwd || original?.ignore?.length || original?.timeoutSeconds || original?.maxFixes !== undefined),
  );
  const [tried, setTried] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string>();
  let nameInput: HTMLInputElement | undefined;

  onMount(() => queueMicrotask(() => nameInput?.focus({ preventScroll: true })));

  const problems = (): Errors => {
    const found: Errors = {};
    if (!name().trim()) found.name = 'Give the check a name.';
    if (!lines(when()).length) found.when = 'Add at least one file pattern.';
    else if (lines(when()).some(line => line.includes('\\'))) found.when = 'Use forward slashes, like src/**.';
    if (!command().trim()) found.command = 'Write the command to run.';
    if (!wholeNumber(timeout(), 1, CHECK_LIMITS.timeoutSecondsCap)) {
      found.timeout = `A whole number from 1 to ${CHECK_LIMITS.timeoutSecondsCap}.`;
    }
    if (!wholeNumber(maxFixes(), 0, CHECK_LIMITS.maxFixesCap)) found.maxFixes = `A whole number from 0 to ${CHECK_LIMITS.maxFixesCap}.`;
    return found;
  };
  const shown = (): Errors => (tried() ? problems() : {});

  const submit = async () => {
    setTried(true);
    const found = problems();
    if (found.timeout || found.maxFixes) setAdvanced(true);
    if (busy() || Object.keys(found).length) return;
    const definition: CheckDefinition = {
      // Keys Unify does not know stay as they were.
      ...original,
      name: name().trim(),
      description: description().trim() || undefined,
      when: lines(when()),
      command: command().trim(),
      cwd: cwd().trim() || undefined,
      ignore: lines(ignore()).length ? lines(ignore()) : undefined,
      timeoutSeconds: timeout().trim() ? Number(timeout()) : undefined,
      maxFixes: maxFixes().trim() ? Number(maxFixes()) : undefined,
    };
    setBusy(true);
    setError(undefined);
    try {
      const saved = await saveCheck(scope(), definition, item?.id);
      selectCheck(saved.id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Entrance class="kd-document wd-document ck-document">
      <header class="kd-topbar">
        <nav class="kd-crumbs type-label" aria-label="Location">
          <span class="kd-crumb current">{item ? `Edit ${checkName(item)}` : 'New check'}</span>
        </nav>
      </header>
      <div class="kd-scroll">
        <form
          class="ck-form"
          noValidate
          onSubmit={event => {
            event.preventDefault();
            void submit();
          }}
          onKeyDown={event => {
            if (event.key === 'Escape') closeForm();
          }}
        >
          <Field label="Name" error={shown().name}>
            <input ref={nameInput} class="ck-input" value={name()} placeholder="Luau lint" onInput={event => setName(event.currentTarget.value)} />
          </Field>
          <Field label="Description" hint="One sentence on what it protects against.">
            <input
              class="ck-input"
              value={description()}
              placeholder="Catches mistakes in Luau code"
              onInput={event => setDescription(event.currentTarget.value)}
            />
          </Field>
          <div class="ck-field">
            <span class="ck-field-label">Where</span>
            <Show when={!item} fallback={<span class="ck-field-fixed">{scopeLabels[scope()]}</span>}>
              <Segmented
                class="ck-segmented"
                label="Where"
                value={scope()}
                onChange={setScope}
                options={[
                  { value: 'project', label: 'This project' },
                  { value: 'global', label: 'Everywhere' },
                ]}
              />
              <span class="ck-field-hint">
                {scope() === 'project' ? 'Only runs in the project you picked.' : 'Runs in every project with matching files.'}
              </span>
            </Show>
          </div>
          <Field
            label="Files to watch"
            error={shown().when}
            hint={lines(when()).length ? `${whenText(lines(when()))}.` : 'One per line. src/**/*.luau means every .luau file inside src.'}
          >
            <textarea
              class="ck-input ck-mono"
              rows={3}
              spellcheck={false}
              value={when()}
              placeholder="src/**/*.luau"
              onInput={event => setWhen(event.currentTarget.value)}
            />
          </Field>
          <Field
            label="Command"
            error={shown().command}
            hint={<>It passes when the command succeeds. Write <code>{'{files}'}</code> where the changed files should go.</>}
          >
            <textarea
              class="ck-input ck-mono"
              rows={2}
              spellcheck={false}
              value={command()}
              placeholder="selene {files}"
              onInput={event => setCommand(event.currentTarget.value)}
            />
          </Field>

          <button type="button" class="ck-advanced" aria-expanded={advanced()} onClick={() => setAdvanced(!advanced())}>
            <Icon name={advanced() ? 'chevron' : 'chevronRight'} size={12} />
            <span>Advanced</span>
          </button>
          <Collapse open={advanced()} class="ck-advanced-wrap">
            <div class="ck-advanced-fields">
              <Field label="Folder to run in" hint="Inside the project. Leave empty for the project folder.">
                <input class="ck-input ck-mono" spellcheck={false} value={cwd()} onInput={event => setCwd(event.currentTarget.value)} />
              </Field>
              <div class="ck-field-pair">
                <Field label="Time limit (seconds)" error={shown().timeout}>
                  <input
                    class="ck-input"
                    inputMode="numeric"
                    value={timeout()}
                    placeholder={String(CHECK_LIMITS.timeoutSeconds)}
                    onInput={event => setTimeoutText(event.currentTarget.value)}
                  />
                </Field>
                <Field label="Most fix tries" error={shown().maxFixes}>
                  <input
                    class="ck-input"
                    inputMode="numeric"
                    value={maxFixes()}
                    placeholder={String(CHECK_LIMITS.maxFixes)}
                    onInput={event => setMaxFixes(event.currentTarget.value)}
                  />
                </Field>
              </div>
              <Field label="Files to ignore" hint="One per line. These never start the check.">
                <textarea
                  class="ck-input ck-mono"
                  rows={2}
                  spellcheck={false}
                  value={ignore()}
                  placeholder="src/vendor/**"
                  onInput={event => setIgnore(event.currentTarget.value)}
                />
              </Field>
            </div>
          </Collapse>

          <Show when={item?.state === 'needsApproval'}>
            <p class="ck-field-hint">Saving also allows this check to run on your computer.</p>
          </Show>
          <Show when={error()}>
            <p class="ck-form-error" role="alert">{error()}</p>
          </Show>
          <div class="ck-form-actions">
            <Button variant="text" onClick={closeForm}>Cancel</Button>
            <Button variant="primary" type="submit" disabled={busy()}>
              {busy() ? 'Saving…' : item ? 'Save' : 'Create check'}
            </Button>
          </div>
        </form>
      </div>
    </Entrance>
  );
}
