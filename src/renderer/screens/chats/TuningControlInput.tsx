/**
 * Controls shared by live tuning panels (TuningPanelCard) and project interfaces (screens/interfaces).
 *
 *   const editor = createControlEditor({ controls: () => panel.controls, editable: () => live(), send: post… });
 *   <TuningControlList editor={editor} />
 *
 *   - Each control renders with the shared primitive for its type: Slider, number field, Select, Toggle,
 *     ColorSwatch or text field. Controls with a `group` sit under one small heading, in order of first appearance.
 *   - Edits show locally at once (optimistic) and `send` at most every ~60 ms, plus one final send when the
 *     gesture ends. Incoming values never overwrite a control the user is holding.
 * Styles: tuning-panel.css.
 */
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type JSX } from 'solid-js';
import { ColorSwatch, Select, Slider, stepDecimals, Toggle } from '../../components';
import type { TuningControl, TuningValue } from '../../protocol';
import './tuning-panel.css';

/** Minimum gap between sends while a control is being dragged or typed in, ms. */
const postInterval = 60;
/** After a gesture ends, an incoming value that disagrees with the local one is trusted only after this long, ms. */
const settleTime = 800;

interface ControlGroup {
  name: string | undefined;
  controls: TuningControl[];
}

export interface ControlEditorOptions {
  /** The controls as the engine last sent them (their `value` is the confirmed value). */
  controls: () => TuningControl[];
  /** False: read-only, edits are ignored. */
  editable: () => boolean;
  /** Posts changed values to the engine. */
  send: (values: Record<string, TuningValue>) => void;
}

export interface ControlEditor {
  controls: () => TuningControl[];
  editable: () => boolean;
  /** The value on screen: the local edit while it is pending, else the engine's. */
  valueOf: (control: TuningControl) => TuningValue;
  /** A change during a gesture: shown now, sent throttled. */
  input: (control: TuningControl, value: TuningValue) => void;
  /** The end of a gesture: sent at once. */
  commit: (control: TuningControl, value: TuningValue) => void;
  setActive: (control: TuningControl, isActive: boolean) => void;
  /** Sends anything still waiting for the throttle. */
  flush: () => void;
  /** Drops every local edit (Reset, Discard, status changes). */
  clearLocal: () => void;
  /** How many controls differ from their default (`initial`). */
  changedCount: () => number;
}

export function formatNumber(control: TuningControl, value: number): string {
  const step = control.step && control.step > 0
    ? control.step
    : control.min !== undefined && control.max !== undefined
      ? (control.max - control.min) / 100
      : 0;
  const decimals = step > 0 ? stepDecimals(step) : 3;
  const text = Number.isInteger(value) ? String(value) : String(Number(value.toFixed(decimals)));
  return control.unit ? `${text} ${control.unit}` : text;
}

/** Optimistic, throttled editing of a set of controls. Call inside a component (it cleans up with it). */
export function createControlEditor(options: ControlEditorOptions): ControlEditor {
  const [local, setLocal] = createSignal<Record<string, TuningValue>>({});
  const active = new Set<string>();
  const touchedAt = new Map<string, number>();
  let pending: Record<string, TuningValue> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const valueOf = (control: TuningControl): TuningValue => {
    const overrides = local();
    return Object.hasOwn(overrides, control.id) ? overrides[control.id] : control.value;
  };

  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!pending) return;
    const values = pending;
    pending = undefined;
    options.send(values);
  };

  const schedule = () => {
    if (timer) return;
    flush();
    timer = setTimeout(() => {
      timer = undefined;
      if (pending) schedule();
    }, postInterval);
  };

  const input = (control: TuningControl, value: TuningValue) => {
    if (!options.editable()) return;
    touchedAt.set(control.id, Date.now());
    setLocal(current => ({ ...current, [control.id]: value }));
    pending = { ...pending, [control.id]: value };
    schedule();
  };

  const commit = (control: TuningControl, value: TuningValue) => {
    if (!options.editable()) return;
    active.delete(control.id);
    touchedAt.set(control.id, Date.now());
    setLocal(current => ({ ...current, [control.id]: value }));
    pending = { ...pending, [control.id]: value };
    flush();
  };

  const setActive = (control: TuningControl, isActive: boolean) => {
    if (isActive) active.add(control.id);
    else active.delete(control.id);
  };

  // Incoming snapshots win for controls the user is not holding, once the engine has caught up (or after a moment).
  createEffect(on(() => options.controls().map(control => control.value), () => {
    const overrides = local();
    const ids = Object.keys(overrides);
    if (!ids.length) return;
    const now = Date.now();
    const next = { ...overrides };
    let changed = false;
    for (const id of ids) {
      if (active.has(id)) continue;
      const control = options.controls().find(candidate => candidate.id === id);
      const agrees = control?.value === overrides[id];
      const stale = now - (touchedAt.get(id) ?? 0) > settleTime;
      if (!control || agrees || stale || !options.editable()) {
        delete next[id];
        changed = true;
      }
    }
    if (changed) setLocal(next);
  }, { defer: true }));

  onCleanup(() => {
    if (timer) clearTimeout(timer);
    flush();
  });

  return {
    controls: options.controls,
    editable: options.editable,
    valueOf,
    input,
    commit,
    setActive,
    flush,
    clearLocal: () => setLocal({}),
    changedCount: () => options.controls().filter(control => valueOf(control) !== control.initial).length,
  };
}

/** The input for one control, by type. */
export function TuningControlInput(props: { control: TuningControl; editor: ControlEditor }): JSX.Element {
  const editor = props.editor;
  const disabled = () => !editor.editable();
  const control = props.control;
  switch (control.type) {
    case 'slider':
      return (
        <div class="tuning-slider">
          <Slider
            value={Number(editor.valueOf(control))}
            min={control.min ?? 0}
            max={control.max ?? 1}
            step={control.step}
            label={control.label}
            valueText={formatNumber(control, Number(editor.valueOf(control)))}
            disabled={disabled()}
            onInput={value => editor.input(control, value)}
            onCommit={value => editor.commit(control, value)}
            onActiveChange={isActive => editor.setActive(control, isActive)}
          />
          <span class="tuning-readout">{formatNumber(control, Number(editor.valueOf(control)))}</span>
        </div>
      );
    case 'number':
      return (
        <div class="tuning-number">
          <input
            class="tuning-field"
            type="number"
            aria-label={control.label}
            value={String(editor.valueOf(control))}
            min={control.min}
            max={control.max}
            step={control.step ?? 'any'}
            disabled={disabled()}
            onFocus={() => editor.setActive(control, true)}
            onInput={event => {
              const parsed = event.currentTarget.valueAsNumber;
              if (Number.isFinite(parsed)) editor.input(control, parsed);
            }}
            onBlur={event => {
              const parsed = event.currentTarget.valueAsNumber;
              if (Number.isFinite(parsed)) editor.commit(control, parsed);
              else {
                editor.setActive(control, false);
                event.currentTarget.value = String(editor.valueOf(control));
              }
            }}
            onKeyDown={event => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
          />
          <Show when={control.unit}>
            <span class="tuning-unit">{control.unit}</span>
          </Show>
        </div>
      );
    case 'dropdown':
      return (
        <Select
          value={String(editor.valueOf(control))}
          options={(control.options || []).map(option => ({ value: option.value, label: option.label || option.value }))}
          disabled={disabled()}
          onChange={value => editor.commit(control, value)}
        />
      );
    case 'checkbox':
      return (
        <Toggle
          checked={editor.valueOf(control) === true}
          label={control.label}
          disabled={disabled()}
          onChange={checked => editor.commit(control, checked)}
        />
      );
    case 'color':
      return (
        <ColorSwatch
          value={String(editor.valueOf(control))}
          label={control.label}
          disabled={disabled()}
          onInput={value => editor.input(control, value)}
          onCommit={value => editor.commit(control, value)}
          onActiveChange={isActive => editor.setActive(control, isActive)}
        />
      );
    default:
      return (
        <input
          class="tuning-field tuning-text"
          type="text"
          aria-label={control.label}
          value={String(editor.valueOf(control))}
          disabled={disabled()}
          onFocus={() => editor.setActive(control, true)}
          onInput={event => editor.input(control, event.currentTarget.value)}
          onBlur={event => editor.commit(control, event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
        />
      );
  }
}

/** Every control of an editor as label | input rows, grouped by `group`. */
export function TuningControlList(props: { editor: ControlEditor }): JSX.Element {
  const groups = createMemo<ControlGroup[]>(() => {
    const result: ControlGroup[] = [];
    for (const control of props.editor.controls()) {
      const existing = result.find(group => group.name === control.group);
      if (existing) existing.controls.push(control);
      else result.push({ name: control.group, controls: [control] });
    }
    return result;
  });

  return (
    <For each={groups()}>
      {group => (
        <section class="tuning-group">
          <Show when={group.name}>
            <div class="tuning-group-name type-caption">{group.name}</div>
          </Show>
          <For each={group.controls}>
            {control => (
              <div
                class="tuning-control"
                classList={{ changed: props.editor.valueOf(control) !== control.initial }}
              >
                <div class="tuning-label">
                  <span class="tuning-label-text">{control.label}</span>
                  <Show when={control.description}>
                    <span class="tuning-control-description">{control.description}</span>
                  </Show>
                </div>
                <div class="tuning-input">
                  <TuningControlInput control={control} editor={props.editor} />
                </div>
              </div>
            )}
          </For>
        </section>
      )}
    </For>
  );
}
