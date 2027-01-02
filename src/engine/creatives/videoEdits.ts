/**
 * What the agent's edits and the descriptions need to know about time: where a new clip goes, how a clip's time reads as
 * text, and what is wrong with a video. Pure.
 */
import { newTime, type ClipTime, type LayerContent, type LayerPlacement, type MotionKey, type Passage, type Picture } from './picture';
import { clipsOf, endFrame, firstFrame, freeTrack, isSound, overlaps, snapped, trackEnd, videoFrames, type Clip } from './timeline';

/** How long a clip without a recording lasts. */
export const STILL_SECONDS = 3;

/** Only what was said. All times are seconds. */
export interface TimeEdit {
  start?: number;
  length?: number;
  track?: number;
  from?: number;
  speed?: number;
  volume?: number;
  fadeIn?: number;
  fadeOut?: number;
  enter?: Partial<Passage>;
  leave?: Partial<Passage>;
  keys?: Partial<MotionKey>[];
}

export const seconds = (value: number): number => Math.round(value * 100) / 100;

const recorded = (content: LayerContent): number | undefined =>
  content.type === 'video' || content.type === 'audio' ? content.duration : undefined;

/** A recording plays to its end, everything else stays a moment. */
export function clipLength(content: LayerContent, from = 0, speed = 1): number {
  const duration = recorded(content);
  return duration === undefined ? STILL_SECONDS : Math.max(0.1, (duration - from) / speed);
}

/** Smaller than the frame, so it is meant to lie over something. */
const isOverlay = (content: LayerContent, placement: LayerPlacement, format: { width: number; height: number }): boolean =>
  content.type === 'text' || placement.width < format.width * 0.98 && placement.height < format.height * 0.98;

/** The lowest free track above everything that shows during this time. */
export function frontTrack(picture: Picture, start: number, length: number, fps: number): number {
  const first = firstFrame(newTime(start, length), fps);
  const end = endFrame(newTime(start, length), fps);
  const under = clipsOf(picture)
    .filter(clip => !isSound(clip.content) && firstFrame(clip.time, fps) < end && endFrame(clip.time, fps) > first)
    .reduce((top, clip) => Math.max(top, clip.time.track), 0);
  return freeTrack(picture, false, start, length, fps, under + 1);
}

/**
 * The time of a new clip. Without a start it goes after the last one on its track. Without a track, footage goes on the
 * bottom one, overlays in front of what shows then and sounds on a free sound track.
 */
export function placedTime(
  picture: Picture,
  content: LayerContent,
  placement: LayerPlacement,
  format: { width: number; height: number },
  edit: TimeEdit,
  fps: number,
): ClipTime {
  const sound = isSound(content);
  const length = snapped(edit.length ?? clipLength(content, edit.from, edit.speed), fps) || 1 / fps;
  const overlay = !sound && isOverlay(content, placement, format);
  const start = snapped(edit.start ?? trackEnd(picture, sound, edit.track ?? (overlay ? 1 : 0)), fps);
  const track = edit.track
    ?? (overlay ? frontTrack(picture, start, length, fps) : freeTrack(picture, sound, start, length, fps));
  return {
    ...newTime(start, length, track),
    ...timeValues(edit),
    start,
    length,
    track,
  };
}

/** The given fields as a change of `time`; a passage may leave out its length. */
export function timeValues(edit: TimeEdit): Partial<ClipTime> {
  return Object.fromEntries(Object.entries(edit).filter(([, value]) => value !== undefined)) as Partial<ClipTime>;
}

/** Keeps a clip inside a recording that was put in its place. */
export function fittedTime(time: ClipTime, content: LayerContent, fps: number): Partial<ClipTime> {
  const duration = recorded(content);
  if (duration === undefined) return {};
  const from = Math.min(time.from, Math.max(0, duration - 1 / fps));
  const length = Math.min(time.length, Math.max(1 / fps, (duration - from) / time.speed));
  return {
    ...(from === time.from ? {} : { from }),
    ...(length === time.length ? {} : { length }),
  };
}

export function describeTime(time: ClipTime, content: LayerContent): string[] {
  const passage = (value: Passage): string => `${value.type} ${seconds(value.length)} s`;
  return [
    `shows ${seconds(time.start)} to ${seconds(time.start + time.length)} s on ${isSound(content) ? 'sound ' : ''}track ${time.track}`,
    ...(time.from ? [`from ${seconds(time.from)} s of the recording`] : []),
    ...(time.speed === 1 ? [] : [`speed ${seconds(time.speed)}`]),
    ...(time.volume === 1 ? [] : [`volume ${seconds(time.volume)}`]),
    ...(time.fadeIn ? [`fades in ${seconds(time.fadeIn)} s`] : []),
    ...(time.fadeOut ? [`fades out ${seconds(time.fadeOut)} s`] : []),
    ...(time.enter.type === 'cut' ? [] : [`enters with ${passage(time.enter)}`]),
    ...(time.leave.type === 'cut' ? [] : [`leaves with ${passage(time.leave)}`]),
    ...(time.keys.length ? [`moves over ${time.keys.length} keys`] : []),
  ];
}

/** Seconds a viewer needs for some words. */
const readingTime = (words: number): number => Math.max(1, words * 0.3);

/** Stretches in which no picture shows, between the start of the video and its end. */
function gaps(picture: Picture, fps: number): [number, number][] {
  const shown = clipsOf(picture)
    .filter(clip => !clip.hidden && !isSound(clip.content))
    .sort((first, second) => first.time.start - second.time.start);
  const found: [number, number][] = [];
  let reached = 0;
  for (const clip of shown) {
    const first = firstFrame(clip.time, fps);
    if (first > reached) found.push([reached, first]);
    reached = Math.max(reached, endFrame(clip.time, fps));
  }
  const end = videoFrames(picture, fps);
  if (end > reached) found.push([reached, end]);
  return found;
}

function clipWarnings(clip: Clip, fps: number): string[] {
  const { time, content, name } = clip;
  const found: string[] = [];
  const duration = recorded(content);
  if (duration !== undefined && time.from + time.length * time.speed > duration + 1.5 / fps) {
    found.push(`"${name}" runs past the end of its recording (${seconds(duration)} s long).`);
  }
  if (content.type === 'text') {
    const words = content.text.split(/\s+/).filter(Boolean).length;
    if (time.length < readingTime(words) - 0.5 / fps) {
      found.push(`"${name}" shows for ${seconds(time.length)} s, too short to read its ${words} ${words === 1 ? 'word' : 'words'}.`);
    }
  }
  return found;
}

export function videoWarnings(picture: Picture, fps: number): string[] {
  return [
    ...overlaps(picture, fps).map(([first, later]) =>
      `"${first.name}" and "${later.name}" overlap on ${isSound(first.content) ? 'sound ' : ''}track ${first.time.track} at ${seconds(later.time.start)} s.`),
    ...gaps(picture, fps).map(([from, to]) => `Nothing shows from ${seconds(from / fps)} to ${seconds(to / fps)} s.`),
    ...clipsOf(picture).filter(clip => !clip.hidden).flatMap(clip => clipWarnings(clip, fps)),
  ];
}
