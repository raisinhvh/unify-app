/** What the timeline's buttons, menus and keys do. Each is one step to undo. */
import { createSignal } from 'solid-js';
import { MAX_CLIPS, type LayerValues, type PassageType } from '@engine/creatives/picture';
import {
  clipsOf,
  closeGap,
  endFrame,
  firstFrame,
  isClip,
  isSound,
  splitClip,
  type Clip,
} from '@engine/creatives/timeline';
import { picture } from './display';
import { edit, select, selection, setValues } from './editor';
import { fps, frame, seek } from './player';

/** Asks the settings of a clip to open how it comes in or goes out. */
export const [askedPassage, setAskedPassage] = createSignal<{ clip: string; side: 'enter' | 'leave' }>();

/** As it is on screen, without the store around it. */
export function clipById(id: string | undefined): Clip | undefined {
  const layer = id === undefined ? undefined : picture()?.layers.find(item => item.id === id);
  return layer && isClip(layer) ? layer : undefined;
}

export const selectedClip = (): Clip | undefined => clipById(selection());

export const isShownAt = (clip: Clip, at: number): boolean =>
  at >= firstFrame(clip.time, fps()) && at < endFrame(clip.time, fps());

/** What a split at the playhead would cut: the selected clip, or else the top picture there, or else the first sound. */
export function splitTarget(): Clip | undefined {
  const at = frame();
  const cuts = (clip: Clip) => at > firstFrame(clip.time, fps()) && at < endFrame(clip.time, fps());
  const mine = selectedClip();
  if (mine) return cuts(mine) ? mine : undefined;
  const current = picture();
  if (!current) return undefined;
  const there = clipsOf(current).filter(clip => !clip.hidden && cuts(clip));
  const rank = (clip: Clip) => (isSound(clip.content) ? -1 - clip.time.track : clip.time.track);
  return there.sort((first, second) => rank(second) - rank(first))[0];
}

export function splitAtPlayhead(): void {
  const clip = splitTarget();
  if (clip) splitAt(clip, frame());
}

export function splitAt(clip: Clip, at: number): void {
  const second = crypto.randomUUID();
  const changes = splitClip(clip, at, fps(), second);
  if (!changes.length) return;
  edit(`Split ${clip.name}`, changes);
  select(second);
}

export function toggleHidden(clip: Clip): void {
  edit(`${clip.hidden ? 'Showed' : 'Hid'} ${clip.name}`, setValues(clip.id, { hidden: !clip.hidden }));
}

export function setTime(clip: Clip, label: string, time: NonNullable<LayerValues['time']>): void {
  edit(label, setValues(clip.id, { time }));
}

/** Empty when there is no gap with something after it. */
export function gapChanges(sound: boolean, track: number, at: number): ReturnType<typeof closeGap> {
  const current = picture();
  return current ? closeGap(current, sound, track, at, fps()) : [];
}

export function closeGapAt(sound: boolean, track: number, at: number): void {
  const changes = gapChanges(sound, track, at);
  if (changes.length) edit('Closed a gap', changes);
}

/** Selects a clip from a list. The playhead moves into it only when it does not show right now. */
export function selectClip(id: string): void {
  select(id);
  const clip = clipById(id);
  if (clip && !isShownAt(clip, frame())) seek(firstFrame(clip.time, fps()));
}

export const secondsText = (seconds: number): string => `${(Math.round(seconds * 10) / 10).toFixed(1)} s`;

export const passageLabels: Record<PassageType, string> = {
  cut: 'Cut',
  fade: 'Fade',
  slideLeft: 'Slide left',
  slideRight: 'Slide right',
  slideUp: 'Slide up',
  slideDown: 'Slide down',
  rise: 'Rise',
  zoom: 'Zoom',
  pop: 'Pop',
  blur: 'Blur',
};

export const passageLabel = (type: PassageType): string => passageLabels[type];

/** A video holds only so many clips. */
export const canDuplicate = (): boolean => !!selectedClip() && (picture()?.layers.length ?? 0) < MAX_CLIPS;
