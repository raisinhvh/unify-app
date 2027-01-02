/**
 * The settings of the open layer, under its row: what it is, when it shows (ClipFields.tsx), where it is, how it mixes
 * with what is below, and its effects. For the whole picture only the effects.
 */
import { createSignal, For, Match, Show, Switch, type JSX } from 'solid-js';
import {
  BLEND_MODES,
  EFFECT_TYPES,
  EFFECTS,
  MAX_EFFECTS,
  type BlendMode,
  type FillContent,
  type Layer,
  type LayerPlacement,
  type PictureChange,
  type TextContent,
} from '@engine/creatives/picture';
import { isClip, type Clip } from '@engine/creatives/timeline';
import { Button, ColorSwatch } from '../../components';
import { ClipFields } from './ClipFields';
import { display, findLayer } from './display';
import {
  addEffect,
  begin,
  commit,
  cropping,
  edit,
  preview,
  select,
  selection,
  setCropping,
  setOpenEffect,
  setValues,
  shownEffect,
  wholePicture,
  type Target,
} from './editor';
import { EffectRow } from './EffectRow';
import { GlyphButton } from './glyphs';
import { NumberField } from './NumberField';
import { QuietMenu } from './QuietMenu';
import { TextFields } from './TextFields';
import { ValueSlider } from './ValueSlider';

const blendNames: Record<BlendMode, string> = {
  normal: 'Normal',
  multiply: 'Multiply',
  screen: 'Screen',
  overlay: 'Overlay',
  softLight: 'Soft light',
  add: 'Add',
};

const setByYou = (layer: Layer, key: string): string | undefined => (layer.yours[key] ? 'Set by you' : undefined);

export function Inspector(props: { entry: string }): JSX.Element {
  const target = (): Target => (props.entry === wholePicture ? undefined : props.entry);
  const layer = () => findLayer(target());
  const clip = (): Clip | undefined => {
    const current = layer();
    return current && isClip(current) ? current : undefined;
  };
  /** Nothing to see, so no place, no opacity and no effects. */
  const sounds = () => layer()?.content.type === 'audio';
  /** The agent had it open. The moment the user reaches for something it is theirs, and stays as it is. */
  const adopt = () => {
    if (selection() === props.entry) return;
    const effect = shownEffect();
    select(props.entry);
    setOpenEffect(effect);
  };
  return (
    <div
      class="creative-inspector"
      on:pointerdown={{ handleEvent: adopt, capture: true }}
      on:focusin={adopt}
    >
      <Show when={layer()}>
        {current => (
          <>
            <Content layer={current()} />
            <Show when={clip()}>{timed => <ClipFields clip={timed()} />}</Show>
            <Show when={!sounds()}>
              <Place layer={current()} />
              <Mix layer={current()} />
            </Show>
          </>
        )}
      </Show>
      <Show when={!sounds()}>
        <Effects target={target()} />
      </Show>
    </div>
  );
}

function Content(props: { layer: Layer }): JSX.Element {
  return (
    <Switch>
      <Match when={props.layer.content.type === 'text' && props.layer.content as TextContent}>
        {content => <TextFields layer={props.layer.id} content={content()} />}
      </Match>
      <Match when={props.layer.content.type === 'fill' && props.layer.content as FillContent}>
        {content => <FillFields layer={props.layer} content={content()} />}
      </Match>
    </Switch>
  );
}

function FillFields(props: { layer: Layer; content: FillContent }): JSX.Element {
  const label = () => `Changed the colour of ${props.layer.name}`;
  const change = (values: Partial<FillContent>): PictureChange[] => [{
    do: 'content',
    layer: props.layer.id,
    content: { ...props.content, ...values },
  }];
  return (
    <div class="creative-fill">
      <ColorSwatch
        value={props.content.color}
        label="Colour"
        onInput={color => preview(change({ color }))}
        onCommit={color => edit(label(), change({ color }))}
      />
      <Show when={props.content.to}>
        {to => (
          <ColorSwatch
            value={to()}
            label="Second colour"
            onInput={next => preview(change({ to: next }))}
            onCommit={next => edit(label(), change({ to: next }))}
          />
        )}
      </Show>
    </div>
  );
}

/** Position, size and turn in pixels of the format. */
function Place(props: { layer: Layer }): JSX.Element {
  const placement = () => props.layer.placement;
  const title = () => setByYou(props.layer, 'placement');
  /** Width and height go together, except for a plain colour, which has no shape to keep. */
  const values = (key: keyof LayerPlacement, value: number): Partial<LayerPlacement> => {
    const { width, height } = placement();
    if (props.layer.content.type === 'fill') return { [key]: value };
    if (key === 'width') return { width: value, height: height * value / width };
    if (key === 'height') return { height: value, width: width * value / height };
    return { [key]: value };
  };
  const field = (key: 'x' | 'y' | 'width' | 'height' | 'rotation', letter: string, label: string, done: string): JSX.Element => (
    <NumberField
      label={label}
      letter={letter}
      value={placement()[key]}
      decimals={key === 'rotation' ? 1 : 0}
      unit={key === 'rotation' ? '°' : undefined}
      min={key === 'width' || key === 'height' ? 2 : undefined}
      title={title()}
      onPull={value => preview(setValues(props.layer.id, { placement: values(key, value) }))}
      onPullEnd={() => commit(`${done} ${props.layer.name}`)}
      onCommit={value => edit(`${done} ${props.layer.name}`, setValues(props.layer.id, { placement: values(key, value) }))}
    />
  );
  return (
    <div class="creative-place">
      {field('x', 'X', 'From the left', 'Moved')}
      {field('y', 'Y', 'From the top', 'Moved')}
      {field('rotation', 'Turn', 'Turn', 'Turned')}
      {field('width', 'W', 'Width', 'Resized')}
      {field('height', 'H', 'Height', 'Resized')}
      <div class="creative-place-buttons">
        <GlyphButton
          name="flip"
          label="Mirror"
          active={placement().flip}
          onClick={() => edit(`Mirrored ${props.layer.name}`, setValues(props.layer.id, { placement: { flip: !placement().flip } }))}
        />
        <Show when={props.layer.content.type === 'image' || props.layer.content.type === 'video'}>
          <GlyphButton
            name="crop"
            label="Crop"
            active={cropping()}
            onClick={() => setCropping(!cropping())}
          />
        </Show>
      </div>
    </div>
  );
}

function Mix(props: { layer: Layer }): JSX.Element {
  const [anchor, setAnchor] = createSignal<HTMLElement>();
  const [choosing, setChoosing] = createSignal(false);
  const label = () => `Changed the opacity of ${props.layer.name}`;
  return (
    <div class="creative-mix">
      <ValueSlider
        label="Opacity"
        value={props.layer.opacity}
        min={0}
        max={1}
        step={0.01}
        neutral={1}
        percent
        title={setByYou(props.layer, 'opacity')}
        onHold={() => begin(props.layer.id)}
        onInput={opacity => preview(setValues(props.layer.id, { opacity }))}
        onCommit={() => commit(label())}
        onSet={opacity => edit(label(), setValues(props.layer.id, { opacity }))}
      />
      <div class="creative-value">
        <span class="creative-value-label type-label" title={setByYou(props.layer, 'blend')}>Blend</span>
        <Button
          ref={setAnchor}
          variant="secondary"
          class="creative-blend"
          trailingIcon="chevron"
          aria-haspopup="menu"
          aria-expanded={choosing()}
          onClick={() => setChoosing(!choosing())}
        >
          {blendNames[props.layer.blend]}
        </Button>
        <QuietMenu
          anchor={anchor()}
          open={choosing()}
          choices
          items={BLEND_MODES.map(blend => ({
            label: blendNames[blend],
            checked: blend === props.layer.blend,
            run: () => edit(`Changed the blend of ${props.layer.name}`, setValues(props.layer.id, { blend })),
          }))}
          onClose={() => setChoosing(false)}
        />
      </div>
    </div>
  );
}

function Effects(props: { target: Target }): JSX.Element {
  const [anchor, setAnchor] = createSignal<HTMLElement>();
  const [adding, setAdding] = createSignal(false);
  const effects = () => (props.target === undefined ? display.effects : findLayer(props.target)?.effects ?? []);
  const wrong = () => (props.target === undefined ? 'layer' : 'picture');
  return (
    <div class="creative-effects">
      <For each={effects()}>
        {effect => <EffectRow target={props.target} effect={effect} />}
      </For>
      <Button
        ref={setAnchor}
        icon="plus"
        class="creative-add-effect"
        disabled={effects().length >= MAX_EFFECTS}
        aria-haspopup="menu"
        aria-expanded={adding()}
        onClick={() => setAdding(!adding())}
      >
        Add effect
      </Button>
      <QuietMenu
        anchor={anchor()}
        open={adding()}
        items={EFFECT_TYPES.filter(type => EFFECTS[type].on !== wrong()).map(type => ({
          label: EFFECTS[type].label,
          run: () => addEffect(props.target, type),
        }))}
        onClose={() => setAdding(false)}
      />
    </div>
  );
}
