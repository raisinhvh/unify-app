/** One effect in the inspector: on or off, its name, and its sliders when it is open. */
import { For, Show, createEffect, on, type JSX } from 'solid-js';
import { EFFECTS, type Effect } from '@engine/creatives/picture';
import { ColorSwatch, IconButton, Toggle } from '../../components';
import { Collapse } from '../../motion';
import { focus } from './director';
import { display, findLayer } from './display';
import {
  begin,
  commit,
  edit,
  effectChange,
  isMine,
  preview,
  removeEffect,
  setOpenEffect,
  shownEffect,
  type Target,
} from './editor';
import { ValueSlider } from './ValueSlider';

/** Long enough for the rows above to have opened. */
const openTime = 380;

export function EffectRow(props: { target: Target; effect: Effect }): JSX.Element {
  let row!: HTMLDivElement;
  const spec = () => EFFECTS[props.effect.type];
  const open = () => shownEffect() === props.effect.id;
  const place = () => (props.target === undefined ? 'the whole picture' : findLayer(props.target)?.name ?? 'the layer');
  const yours = () => {
    const holder = props.target === undefined ? display.yours : findLayer(props.target)?.yours;
    return holder?.[`effect:${props.effect.id}`] ? 'Set by you' : undefined;
  };
  const byAgent = () => focus()?.effect === props.effect.id;
  const change = (values: Record<string, number>) => effectChange(props.target, props.effect.id, { values });
  /** -100 to 100 reads better than -1 to 1; brightness is in stops. */
  const percent = (key: string, step: number) => step === 0.01 && key !== 'exposure';

  // The agent's hand is on it: bring it into view, unless the user is busy elsewhere in the panel.
  createEffect(on(byAgent, active => {
    if (!active || isMine()) return;
    window.setTimeout(() => {
      if (row.isConnected && byAgent() && !isMine()) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, openTime);
  }));

  return (
    <div ref={row} class="creative-effect" classList={{ off: !props.effect.on, agent: byAgent(), open: open() }}>
      <div class="creative-effect-head">
        <Toggle
          checked={props.effect.on}
          label={`${spec().label} on`}
          onChange={on => edit(
            `Turned ${spec().label.toLowerCase()} ${on ? 'on' : 'off'} on ${place()}`,
            effectChange(props.target, props.effect.id, { on }),
          )}
        />
        <button
          type="button"
          class="creative-effect-name type-body"
          aria-expanded={open()}
          title={yours()}
          onClick={() => setOpenEffect(open() ? undefined : props.effect.id)}
        >
          {spec().label}
        </button>
        <IconButton
          icon="close"
          label="Remove"
          size="small"
          class="creative-effect-remove"
          onClick={() => removeEffect(props.target, props.effect)}
        />
      </div>
      <Collapse open={open()}>
        <div class="creative-effect-body">
          <For each={Object.entries(spec().fields)}>
            {([key, field]) => {
              const label = () => `Changed ${spec().label.toLowerCase()} on ${place()}`;
              return (
                <ValueSlider
                  label={field.label}
                  value={props.effect.values[key]}
                  min={field.min}
                  max={field.max}
                  step={field.step}
                  neutral={field.neutral}
                  percent={percent(key, field.step)}
                  title={yours()}
                  onHold={() => begin(props.target)}
                  onInput={value => preview(change({ [key]: value }))}
                  onCommit={() => commit(label())}
                  onSet={value => edit(label(), change({ [key]: value }))}
                />
              );
            }}
          </For>
          <Show when={props.effect.color}>
            {color => (
              <div class="creative-value creative-value-color">
                <span class="creative-value-label type-label">Colour</span>
                <ColorSwatch
                  value={color()}
                  label={`${spec().label} colour`}
                  onInput={next => preview(effectChange(props.target, props.effect.id, { color: next }))}
                  onCommit={next => edit(
                    `Changed the colour of ${spec().label.toLowerCase()} on ${place()}`,
                    effectChange(props.target, props.effect.id, { color: next }),
                  )}
                />
              </div>
            )}
          </Show>
        </div>
      </Collapse>
    </div>
  );
}
