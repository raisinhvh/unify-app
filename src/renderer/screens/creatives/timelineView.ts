/**
 * How the timeline is looked at: how far it is zoomed in and scrolled, its height, and which track lies where. Nothing here
 * changes the video. Positions along the time are px from the start of the video, positions across are px from the top of
 * the first track.
 */
import { createSignal } from 'solid-js';
import { clipsOf, isSound } from '@engine/creatives/timeline';
import type { Picture } from '@engine/creatives/picture';
import type { ClipInMaking } from '@engine/creatives/types';
import { readPersisted, writePersisted } from '../../persist';

export const pictureRowHeight = 54;
export const soundRowHeight = 40;
/** Between two tracks. */
export const rowGap = 4;
/** Between the pictures and the sounds. */
export const kindGap = 12;
export const rulerHeight = 26;
/** Empty space before the first frame, so its handle can be taken. */
export const sideInset = 16;
/** Px per second. */
export const closest = 600;
/** How far beyond the end one can scroll, as a share of what is visible. */
export const roomAfter = 0.35;

/** Visible part, in px along the time. */
export const [viewWidth, setViewWidth] = createSignal(0);
export const [scrollLeft, setScrollLeft] = createSignal(0);

/** Undefined while the whole video is fitted into the view. */
export const [chosenZoom, setChosenZoom] = createSignal<number>();

const snappingKey = 'creatives.timeline.snapping';
const heightKey = 'creatives.timeline.height';
const [snapping, keepSnapping] = createSignal(readPersisted<boolean>(snappingKey, true));
const [chosenHeight, keepHeight] = createSignal<number | undefined>(readPersisted<number | undefined>(heightKey, undefined));
export { chosenHeight, snapping };

export function setSnapping(on: boolean): void {
  keepSnapping(on);
  writePersisted(snappingKey, on);
}

/** Undefined lets the height follow the number of tracks again. */
export function setChosenHeight(height: number | undefined): void {
  keepHeight(height);
  writePersisted(heightKey, height);
}

/* Zoom ------------------------------------------------------------------------------------------------------- */

/** The label of the last mark stands behind the end. */
const endRoom = 44;
const emptySeconds = 20;
const shortest = 4;

/** Px per second that shows the whole video with a little room behind it. */
export function fitZoom(seconds: number): number {
  const wide = Math.max(1, viewWidth() - sideInset - endRoom);
  return Math.min(closest, wide / Math.max(shortest, seconds || emptySeconds));
}

export const zoomOf = (seconds: number): number => chosenZoom() ?? fitZoom(seconds);

/** Not further out than twice the whole video, not closer than single frames. */
export function clampZoom(zoom: number, seconds: number): number {
  return Math.min(closest, Math.max(fitZoom(seconds) / 2, zoom));
}

/* Ruler ------------------------------------------------------------------------------------------------------ */

const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
const leastLabelSpace = 72;

export interface RulerMark {
  at: number;
  /** Missing on the small marks between. */
  label?: string;
}

/** The marks between two times, for a zoom. */
export function rulerMarks(from: number, to: number, zoom: number): RulerMark[] {
  const step = steps.find(item => item * zoom >= leastLabelSpace) ?? steps[steps.length - 1];
  const parts = step === 15 || step === 30 ? 3 : step === 2 || step === 0.2 || step === 120 ? 4 : 5;
  const small = step / parts;
  const marks: RulerMark[] = [];
  const first = Math.max(0, Math.floor(from / small));
  for (let index = first; index * small <= to; index++) {
    marks.push({
      at: index * small,
      ...(index % parts === 0 ? { label: rulerLabel(index / parts * step, step) } : {}),
    });
  }
  return marks;
}

function rulerLabel(seconds: number, step: number): string {
  return step < 1 ? clock(seconds) : clock(seconds).replace(/\.\d$/, '');
}

/** 72.34 is "1:12.3". */
export function clock(seconds: number): string {
  // Times sit on frames, so 1.2999 is 1.3; without this it would read one tenth early.
  const tenths = Math.floor(Math.max(0, seconds) * 10 + 0.001);
  const minutes = Math.floor(tenths / 600);
  return `${minutes}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`;
}

/* Tracks ----------------------------------------------------------------------------------------------------- */

export interface Row {
  sound: boolean;
  track: number;
  top: number;
  height: number;
}

export interface Rows {
  list: Row[];
  height: number;
}

/** Pictures with the highest track on top, then sounds with the lowest first. Empty tracks between used ones stay. */
export function layRows(picture: Picture | undefined, making: readonly ClipInMaking[]): Rows {
  const highest = { picture: 0, sound: -1 };
  const count = (sound: boolean, track: number) => {
    const kind = sound ? 'sound' : 'picture';
    highest[kind] = Math.max(highest[kind], track);
  };
  for (const clip of picture ? clipsOf(picture) : []) count(isSound(clip.content), clip.time.track);
  for (const clip of making) count(!!clip.sound, clip.time.track);
  const list: Row[] = [];
  let top = 0;
  for (let track = highest.picture; track >= 0; track--) {
    list.push({ sound: false, track, top, height: pictureRowHeight });
    top += pictureRowHeight + rowGap;
  }
  if (highest.sound >= 0) top += kindGap - rowGap;
  for (let track = 0; track <= highest.sound; track++) {
    list.push({ sound: true, track, top, height: soundRowHeight });
    top += soundRowHeight + rowGap;
  }
  return { list, height: Math.max(0, top - rowGap) };
}

export const rowOf = (rows: Rows, sound: boolean, track: number): Row | undefined =>
  rows.list.find(row => row.sound === sound && row.track === track);

/** The track of a kind under a height; just above or below the last one it is a new one. */
export function trackAt(rows: Rows, sound: boolean, y: number): number {
  const own = rows.list.filter(row => row.sound === sound);
  if (!own.length) return 0;
  const inside = own.find(row => y >= row.top - rowGap / 2 && y < row.top + row.height + rowGap / 2);
  if (inside) return inside.track;
  const last = own[own.length - 1];
  const top = Math.max(...own.map(row => row.track));
  if (sound) return y < own[0].top ? 0 : last.track + 1;
  return y < own[0].top ? top + 1 : 0;
}
