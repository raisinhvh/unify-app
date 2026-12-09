/**
 * A live tuning panel an agent added to the chat (docs/contracts/tuning.md).
 *
 *   - Each control renders with the shared primitive for its type: Slider, number field, Select, Toggle,
 *     ColorSwatch or text field. Controls with a `group` sit under one small heading, in order of first appearance.
 *   - Edits show locally at once (optimistic) and post `tuningChange` at most every ~60 ms, plus one final post
 *     when the gesture ends. Incoming `tuningEvent` values never overwrite a control the user is holding.
 *   - Keep (primary), Reset and Discard post `tuningAction`. Kept / discarded panels are read-only with a status line.
 *   - `applyState.error` shows inline under the title.
 */
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type JSX } from 'solid-js';
import { Button, ColorSwatch, Select, Slider, stepDecimals, Toggle } from '../../components';
import { post } from '../../bridge';
import type { TuningControl, TuningPanel, TuningValue } from '../../protocol';
import './timeline.css';
import './tuning-panel.css';

/** Minimum gap between `tuningChange` posts while a control is being dragged or typed in, ms. */
const postInterval = 60;
/** After a gesture ends, an incoming value that disagrees with the local one is trusted only after this long, ms. */
const settleTime = 800;

interface ControlGroup {
  name: string | undefined;
  controls: TuningControl[];
}

function formatNumber(control: TuningControl, value: number): string {
  const step = control.step && control.step > 0
    ? control.step
    : control.min !== undefined && control.max !== undefined
      ? (control.max - control.min) / 100
      : 0;
  const decimals = step > 0 ? stepDecimals(step) : 3;
  const text = Number.isInteger(value) ? String(value) : String(Number(value.toFixed(decimals)));
  return control.unit ? `${text} ${control.unit}` : text;
}

export function TuningPanelCard(props: { chatId: string; panel: TuningPanel }): JSX.Element {
  const [local, setLocal] = createSignal<Record<string, TuningValue>>({});
  const active = new Set<string>();
  const touchedAt = new Map<string, number>();
  let pending: Record<string, TuningValue> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const live = () => props.panel.status === 'live';

  const groups = createMemo<ControlGroup[]>(() => {
    const result: ControlGroup[] = [];
    for (const control of props.panel.controls) {
      const existing = result.find(group => group.name === control.group);
      if (existing) existing.controls.push(control);
      else result.push({ name: control.group, controls: [control] });
    }
    return result;
  });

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
    post({ type: 'tuningChange', sessionId: props.chatId, panelId: props.panel.panelId, values });
  };

  const schedule = () => {
    if (timer) return;
    flush();
    timer = setTimeout(() => {
      timer = undefined;
      if (pending) schedule();
    }, postInterval);
  };

  /** A change during a gesture: show it now, post throttled. */
  const input = (control: TuningControl, value: TuningValue) => {
    if (!live()) return;
    touchedAt.set(control.id, Date.now());
    setLocal(current => ({ ...current, [control.id]: value }));
    pending = { ...pending, [control.id]: value };
    schedule();
  };

  /** The end of a gesture: post the final value at once. */
  const commit = (control: TuningControl, value: TuningValue) => {
    if (!live()) return;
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
  createEffect(on(() => props.panel.controls.map(control => control.value), () => {
    const overrides = local();
    const ids = Object.keys(overrides);
    if (!ids.length) return;
    const now = Date.now();
    const next = { ...overrides };
    let changed = false;
    for (const id of ids) {
      if (active.has(id)) continue;
      const control = props.panel.controls.find(candidate => candidate.id === id);
      const agrees = control?.value === overrides[id];
      const stale = now - (touchedAt.get(id) ?? 0) > settleTime;
      if (!control || agrees || stale || !live()) {
        delete next[id];
        changed = true;
      }
    }
    if (changed) setLocal(next);
  }, { defer: true }));

  // Reset / Discard / Keep end every local override.
  createEffect(on(() => props.panel.status, () => setLocal({}), { defer: true }));

  onCleanup(() => {
    if (timer) clearTimeout(timer);
    flush();
  });

  const action = (kind: 'keep' | 'reset' | 'discard') => {
    flush();
    if (kind !== 'keep') setLocal({});
    post({ type: 'tuningAction', sessionId: props.chatId, panelId: props.panel.panelId, action: kind });
  };

  const changedCount = () => props.panel.controls.filter(control => valueOf(control) !== control.initial).length;

  const statusLine = () => {
    if (props.panel.status === 'kept') return 'Kept. Final values sent to the agent.';
    if (props.panel.status === 'discarded') return 'Discarded. Original values restored.';
    return undefined;
  };

  const applyCaption = () => {
    const apply = props.panel.applyState;
    if (!apply || !props.panel.apply.tool) return undefined;
    if (apply.state === 'applying') return `Applying via ${props.panel.apply.tool}…`;
    if (apply.state === 'idle' && apply.appliedAt) return `Live via ${props.panel.apply.tool}`;
    return undefined;
  };

  const renderControl = (control: TuningControl): JSX.Element => {
    const disabled = () => !live();
    switch (control.type) {
      case 'slider':
        return (
          <div class="tuning-slider">
            <Slider
              value={Number(valueOf(control))}
              min={control.min ?? 0}
              max={control.max ?? 1}
              step={control.step}
              label={control.label}
              valueText={formatNumber(control, Number(valueOf(control)))}
              disabled={disabled()}
              onInput={value => input(control, value)}
              onCommit={value => commit(control, value)}
              onActiveChange={isActive => setActive(control, isActive)}
            />
            <span class="tuning-readout">{formatNumber(control, Number(valueOf(control)))}</span>
          </div>
        );
      case 'number':
        return (
          <div class="tuning-number">
            <input
              class="tuning-field"
              type="number"
              aria-label={control.label}
              value={String(valueOf(control))}
              min={control.min}
              max={control.max}
              step={control.step ?? 'any'}
              disabled={disabled()}
              onFocus={() => setActive(control, true)}
              onInput={event => {
                const parsed = event.currentTarget.valueAsNumber;
                if (Number.isFinite(parsed)) input(control, parsed);
              }}
              onBlur={event => {
                const parsed = event.currentTarget.valueAsNumber;
                if (Number.isFinite(parsed)) commit(control, parsed);
                else {
                  setActive(control, false);
                  event.currentTarget.value = String(valueOf(control));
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
            value={String(valueOf(control))}
            options={(control.options || []).map(option => ({ value: option.value, label: option.label || option.value }))}
            disabled={disabled()}
            onChange={value => commit(control, value)}
          />
        );
      case 'checkbox':
        return (
          <Toggle
            checked={valueOf(control) === true}
            label={control.label}
            disabled={disabled()}
            onChange={checked => commit(control, checked)}
          />
        );
      case 'color':
        return (
          <ColorSwatch
            value={String(valueOf(control))}
            label={control.label}
            disabled={disabled()}
            onInput={value => input(control, value)}
            onCommit={value => commit(control, value)}
            onActiveChange={isActive => setActive(control, isActive)}
          />
        );
      default:
        return (
          <input
            class="tuning-field tuning-text"
            type="text"
            aria-label={control.label}
            value={String(valueOf(control))}
            disabled={disabled()}
            onFocus={() => setActive(control, true)}
            onInput={event => input(control, event.currentTarget.value)}
            onBlur={event => commit(control, event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
          />
        );
    }
  };

  return (
    <div
      class="feed-entry interrupt-row tuning-panel"
      classList={{ resolved: !live() }}
    >
      <div class="tuning-head">
        <div class="interrupt-title">{props.panel.title}</div>
        <Show when={props.panel.description}>
          <div class="tuning-description">{props.panel.description}</div>
        </Show>
        <Show when={props.panel.applyState?.state === 'error' && props.panel.applyState.error}>
          {error => <div class="tuning-error">{error()}</div>}
        </Show>
      </div>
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
                  classList={{ changed: valueOf(control) !== control.initial }}
                >
                  <div class="tuning-label">
                    <span class="tuning-label-text">{control.label}</span>
                    <Show when={control.description}>
                      <span class="tuning-control-description">{control.description}</span>
                    </Show>
                  </div>
                  <div class="tuning-input">{renderControl(control)}</div>
                </div>
              )}
            </For>
          </section>
        )}
      </For>
      <Show
        when={live()}
        fallback={<div class="tuning-status type-caption">{statusLine()}</div>}
      >
        <div class="interrupt-actions tuning-actions">
          <Button variant="primary" onClick={() => action('keep')}>Keep</Button>
          <Button variant="secondary" disabled={changedCount() === 0} onClick={() => action('reset')}>Reset</Button>
          <Button variant="ghost" onClick={() => action('discard')}>Discard</Button>
          <Show when={applyCaption()}>
            {caption => <span class="tuning-apply type-caption">{caption()}</span>}
          </Show>
        </div>
      </Show>
    </div>
  );
}
