/**
 * When a clip shows, how loud it is and how it comes in and goes out. First in the settings of a clip; what does not fit
 * a clip (the speed of a title, the volume of a picture) is left out.
 */
import { createEffect, createSignal, Show, type JSX } from 'solid-js';
import { unwrap } from 'solid-js/store';
import { PASSAGE_TYPES, type ClipTime, type Passage, type PictureChange } from '@engine/creatives/picture';
import {
  clipsOf,
  endFrame,
  firstFrame,
  freeTrack,
  hasSound,
  isFree,
  isSound,
  snapped,
  toFrame,
  trimmed,
  type Clip,
} from '@engine/creatives/timeline';
import { Button } from '../../components';
import { picture } from './display';
import { begin, commit, edit, preview, setValues } from './editor';
import { NumberField } from './NumberField';
import { fps } from './player';
import { QuietMenu } from './QuietMenu';
import { askedPassage, passageLabel, setAskedPassage } from './timelineActions';
import { ValueSlider } from './ValueSlider';

const usualPassage = 0.4;
const shortestPassage = 0.05;
const slowest = 0.1;
const fastest = 10;
/** The longest fade the slider offers; a longer one can be typed or dragged on the timeline. */
const longestFade = 5;

type Side = 'enter' | 'leave';
type Group = 'time' | 'sound' | 'motion';

export function ClipFields(props: { clip: Clip }): JSX.Element {
  const time = () => props.clip.time;
  const content = () => props.clip.content;
  const recorded = () => content().type === 'video' || content().type === 'audio';
  const title = (group: Group, otherwise?: string) => (props.clip.yours[group] ? 'Set by you' : otherwise);
  const change = (values: Partial<ClipTime>): PictureChange[] => setValues(props.clip.id, { time: values });

  /** As it was when a number was taken hold of: every step of a pull is worked out from there. */
  let pulled: Clip | undefined;
  const base = (): Clip => pulled ?? props.clip;

  /** A clip that no longer fits between its neighbours goes to the next free track, never over another clip. */
  const placed = (values: Partial<ClipTime>): Partial<ClipTime> => {
    const current = picture();
    if (!current) return values;
    const { start, length, track } = { ...base().time, ...values };
    const sound = isSound(content());
    if (isFree(current, sound, track, start, length, fps(), [base().id])) return values;
    return { ...values, track: freeTrack(current, sound, start, length, fps(), track + 1) };
  };

  const started = (start: number) => placed({ start: snapped(start, fps()) });

  /** As long as the recording lasts, and at most until the next clip on its track. */
  const lasting = (length: number): Partial<ClipTime> => {
    const current = picture();
    const first = firstFrame(base().time, fps());
    const sound = isSound(content());
    const next = (current ? clipsOf(current) : [])
      .filter(clip => clip.id !== base().id
        && isSound(clip.content) === sound
        && clip.time.track === base().time.track
        && firstFrame(clip.time, fps()) > first)
      .reduce((least, clip) => Math.min(least, firstFrame(clip.time, fps())), Infinity);
    const most = Math.max(next, endFrame(base().time, fps()));
    return trimmed(base(), 'end', Math.min(most, first + toFrame(length, fps())), fps());
  };

  /** The same part of the recording, so the clip gets shorter or longer, and its movement with it. */
  const paced = (speed: number): Partial<ClipTime> => {
    const factor = base().time.speed / speed;
    return placed({
      speed,
      length: Math.max(1 / fps(), base().time.length * factor),
      ...(base().time.keys.length ? { keys: base().time.keys.map(key => ({ ...key, at: key.at * factor })) } : {}),
    });
  };

  const number = (
    name: string,
    value: () => number,
    range: { min: number; max?: number; step: number },
    hint: string,
    done: string,
    changed: (value: number) => Partial<ClipTime>,
  ): JSX.Element => (
    <NumberField
      label={name}
      letter={name}
      value={value()}
      decimals={2}
      step={range.step}
      min={range.min}
      max={range.max}
      title={title('time', hint)}
      onPull={next => {
        pulled ??= structuredClone(unwrap(props.clip));
        preview(change(changed(next)));
      }}
      onPullEnd={() => {
        pulled = undefined;
        commit(`${done} ${props.clip.name}`);
      }}
      onCommit={next => edit(`${done} ${props.clip.name}`, change(changed(next)))}
    />
  );

  const fade = (key: 'fadeIn' | 'fadeOut', label: string): JSX.Element => (
    <ValueSlider
      label={label}
      value={time()[key]}
      min={0}
      max={Math.min(time().length, Math.max(longestFade, time()[key]))}
      step={0.05}
      neutral={0}
      title={title('sound')}
      onHold={() => begin(props.clip.id)}
      onInput={value => preview(change({ [key]: value }))}
      onCommit={() => commit(`Changed the fade of ${props.clip.name}`)}
      onSet={value => edit(`Changed the fade of ${props.clip.name}`, change({ [key]: value }))}
    />
  );

  return (
    <div class="creative-clip-fields">
      <div class="creative-place">
        {number('Start', () => time().start, { min: 0, step: 0.1 }, 'Starts at, in seconds', 'Moved', started)}
        {number('Length', () => time().length, { min: 1 / fps(), step: 0.1 }, 'Length in seconds', 'Changed the length of', lasting)}
        <Show when={recorded()}>
          {number(
            'Speed',
            () => time().speed,
            { min: slowest, max: fastest, step: 0.05 },
            '1 is as recorded, 2 is twice as fast',
            'Changed the speed of',
            paced,
          )}
        </Show>
      </div>
      <Show when={hasSound(props.clip)}>
        <div class="creative-mix">
          <ValueSlider
            label="Volume"
            value={time().volume}
            min={0}
            max={2}
            step={0.01}
            neutral={1}
            percent
            title={title('sound')}
            onHold={() => begin(props.clip.id)}
            onInput={volume => preview(change({ volume }))}
            onCommit={() => commit(`Changed the volume of ${props.clip.name}`)}
            onSet={volume => edit(`Changed the volume of ${props.clip.name}`, change({ volume }))}
          />
          {fade('fadeIn', 'Fade in')}
          {fade('fadeOut', 'Fade out')}
        </div>
      </Show>
      <Show when={!isSound(content())}>
        <div class="creative-mix">
          <PassageField clip={props.clip} side="enter" title={title('motion')} />
          <PassageField clip={props.clip} side="leave" title={title('motion')} />
          <Show when={time().keys.length}>
            <div class="creative-moves type-body">
              <span title={title('motion')}>Moves while it shows</span>
              <Button onClick={() => edit(`Removed the movement of ${props.clip.name}`, change({ keys: [] }))}>Remove</Button>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}

function PassageField(props: { clip: Clip; side: Side; title?: string }): JSX.Element {
  const [anchor, setAnchor] = createSignal<HTMLElement>();
  const [choosing, setChoosing] = createSignal(false);
  const passage = () => props.clip.time[props.side];
  const label = () => (props.side === 'enter' ? 'Comes in' : 'Goes out');
  const done = () => `Changed how ${props.clip.name} ${props.side === 'enter' ? 'comes in' : 'goes out'}`;
  const change = (values: Partial<Passage>): PictureChange[] =>
    setValues(props.clip.id, { time: { [props.side]: { ...passage(), ...values } } });

  // Its mark on the timeline was clicked. The settings may still be sliding open, and the menu stands beside the button.
  createEffect(() => {
    const asked = askedPassage();
    const button = anchor();
    if (!button || asked?.clip !== props.clip.id || asked.side !== props.side) return;
    setAskedPassage(undefined);
    window.setTimeout(() => {
      if (!button.isConnected) return;
      button.scrollIntoView({ block: 'nearest' });
      setChoosing(true);
    }, 260);
  });

  return (
    <div class="creative-value creative-passage">
      <span class="creative-value-label type-label" title={props.title}>{label()}</span>
      <Button
        ref={setAnchor}
        variant="secondary"
        class="creative-blend"
        trailingIcon="chevron"
        aria-label={`${label()}: ${passageLabel(passage().type)}`}
        aria-haspopup="menu"
        aria-expanded={choosing()}
        onClick={() => setChoosing(!choosing())}
      >
        {passageLabel(passage().type)}
      </Button>
      <Show when={passage().type !== 'cut'}>
        <NumberField
          label={`${label()}, seconds`}
          title="Seconds"
          value={passage().length}
          decimals={2}
          step={0.1}
          min={shortestPassage}
          max={Math.max(shortestPassage, Math.min(10, props.clip.time.length))}
          onCommit={length => edit(done(), change({ length }))}
        />
      </Show>
      <QuietMenu
        anchor={anchor()}
        open={choosing()}
        choices
        items={PASSAGE_TYPES.map(type => ({
          label: passageLabel(type),
          checked: type === passage().type,
          run: () => edit(done(), change({
            type,
            length: type === 'cut' ? 0 : passage().length || Math.min(usualPassage, props.clip.time.length),
          })),
        }))}
        onClose={() => setChoosing(false)}
      />
    </div>
  );
}
