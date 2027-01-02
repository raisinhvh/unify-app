/**
 * The hidden <video> and <audio> elements behind the player: a small pool, one element per clip at or just ahead of the
 * playhead. While the video runs they play through Web Audio gains and are kept in step with the player's clock; while
 * it rests they are silent and only seek, always to the newest time asked for.
 */

export interface Wanted {
  clip: string;
  url: string;
  kind: 'video' | 'audio';
  /** Seconds into the recording that belong to this moment. */
  time: number;
  speed: number;
  /** Loudness now, 0..2. */
  gain: number;
  /** Plays along; otherwise it only stands ready at `time`. */
  run: boolean;
}

const mostElements = 8;
const farOff = 0.15;
const closeEnough = 0.03;
const mostNudge = 0.05;
const seekEvery = 500;
const retryTime = 5_000;
/** The first instant of a frame can still show the one before it. */
const intoFrame = 0.004;

interface Entry {
  element: HTMLMediaElement;
  url: string;
  clip: string;
  source?: MediaElementAudioSourceNode;
  gain?: GainNode;
  /** Where it should be, in seconds. */
  target: number;
  /** A newer time came while it was seeking. */
  waiting?: number;
  sought: number;
  used: number;
  failed: boolean;
}

const entries: Entry[] = [];
const listeners = new Set<() => void>();
let context: AudioContext | undefined;
let runningNow = false;
let turn = 0;

const announce = () => listeners.forEach(listener => listener());

/** Called when a recording has a new picture to show. */
export function onPicture(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function audioContext(): AudioContext | undefined {
  if (context) return context;
  try {
    context = new AudioContext({ latencyHint: 'interactive' });
    // Nothing sounds, or runs, until the video is played.
    void context.suspend().catch(() => undefined);
  } catch {
    // No sound device: the pictures still play.
  }
  return context;
}

/** Seconds of the sound clock, or nothing while it does not run. */
export const soundTime = (): number | undefined => (context?.state === 'running' ? context.currentTime : undefined);

export function wakeSound(): void {
  void audioContext()?.resume().catch(() => undefined);
}

export function restSound(): void {
  runningNow = false;
  for (const entry of entries) {
    entry.element.pause();
    setGain(entry, 0, true);
  }
  void context?.suspend().catch(() => undefined);
}

function setGain(entry: Entry, value: number, atOnce = false): void {
  if (!entry.gain || !context) return;
  const level = Math.max(0, Math.min(2, value));
  if (atOnce) {
    entry.gain.gain.cancelScheduledValues(context.currentTime);
    entry.gain.gain.value = level;
  } else {
    entry.gain.gain.setTargetAtTime(level, context.currentTime, 0.02);
  }
}

function seekTo(entry: Entry, time: number): void {
  const { element } = entry;
  if (element.seeking) {
    entry.waiting = time;
    return;
  }
  entry.waiting = undefined;
  const length = Number.isFinite(element.duration) ? element.duration : Infinity;
  const wanted = Math.max(0, Math.min(time + intoFrame, length));
  if (Math.abs(element.currentTime - wanted) > 0.001) element.currentTime = wanted;
}

function create(url: string, kind: Wanted['kind']): Entry {
  const element = document.createElement(kind);
  element.crossOrigin = 'anonymous';
  element.preload = 'auto';
  element.preservesPitch = true;
  if (element instanceof HTMLVideoElement) element.playsInline = true;
  const entry: Entry = { element, url, clip: '', target: 0, sought: 0, used: 0, failed: false };
  element.addEventListener('seeked', () => {
    if (entry.waiting !== undefined) seekTo(entry, entry.waiting);
    announce();
  });
  element.addEventListener('loadeddata', () => {
    entry.failed = false;
    seekTo(entry, entry.target);
    announce();
  });
  element.addEventListener('error', () => {
    if (!element.getAttribute('src')) return;
    entry.failed = true;
    announce();
    window.setTimeout(() => {
      if (entry.failed && entries.includes(entry)) element.load();
    }, retryTime);
  });
  element.src = url;
  const sound = audioContext();
  if (sound) {
    try {
      entry.source = sound.createMediaElementSource(element);
      entry.gain = sound.createGain();
      entry.gain.gain.value = 0;
      entry.source.connect(entry.gain).connect(sound.destination);
    } catch {
      element.muted = true;
    }
  }
  entries.push(entry);
  return entry;
}

function drop(entry: Entry): void {
  entries.splice(entries.indexOf(entry), 1);
  entry.element.pause();
  entry.element.removeAttribute('src');
  entry.element.load();
  entry.source?.disconnect();
  entry.gain?.disconnect();
}

function follow(entry: Entry, item: Wanted): void {
  const { element } = entry;
  entry.target = item.time;
  const length = Number.isFinite(element.duration) ? element.duration : Infinity;
  // A recording at its end would start over when told to play; its last picture stays instead.
  if (!runningNow || !item.run || item.time >= length - 0.05) {
    if (!element.paused) element.pause();
    setGain(entry, 0, !runningNow);
    seekTo(entry, item.time);
    return;
  }
  const speed = Math.max(0.0625, Math.min(16, item.speed));
  const drift = element.currentTime - item.time;
  let rate = speed;
  const now = performance.now();
  if (element.paused) {
    if (Math.abs(drift) > closeEnough) seekTo(entry, item.time);
    void element.play().catch(() => undefined);
  } else if (Math.abs(drift) > farOff) {
    if (!element.seeking && now - entry.sought > seekEvery) {
      entry.sought = now;
      // Ahead by what a seek usually costs.
      seekTo(entry, item.time + 0.05 * speed);
    }
  } else if (Math.abs(drift) > closeEnough) {
    rate = speed * (1 - Math.max(-mostNudge, Math.min(mostNudge, drift * 1.2)));
  }
  if (Math.abs(element.playbackRate - rate) > 0.002) element.playbackRate = rate;
  setGain(entry, item.gain);
}

/** What the playhead needs now and soon. The first ones win when there are more than the pool holds. */
export function setWanted(wanted: readonly Wanted[], running: boolean): void {
  runningNow = running;
  turn += 1;
  const list = wanted.slice(0, mostElements);
  const taken = new Map<Wanted, Entry>();
  const free = new Set(entries);
  for (const item of list) {
    const own = entries.find(entry => entry.clip === item.clip && entry.url === item.url);
    if (own && free.delete(own)) taken.set(item, own);
  }
  for (const item of list) {
    if (taken.has(item)) continue;
    const spare = [...free].find(entry => entry.url === item.url);
    if (spare) free.delete(spare);
    taken.set(item, spare ?? create(item.url, item.kind));
  }
  for (const entry of free) {
    if (!entry.element.paused) entry.element.pause();
    setGain(entry, 0, true);
  }
  for (const [item, entry] of taken) {
    entry.clip = item.clip;
    entry.used = turn;
    follow(entry, item);
  }
  const idle = entries.filter(entry => entry.used !== turn).sort((a, b) => a.used - b.used);
  while (entries.length > mostElements && idle.length) drop(idle.shift()!);
}

const entryOf = (clip: string): Entry | undefined => entries.find(entry => entry.clip === clip && entry.used === turn);

export const mediaElement = (clip: string): HTMLMediaElement | undefined => entryOf(clip)?.element;

export const mediaFailed = (clip: string): boolean => entryOf(clip)?.failed ?? false;

/** True when the clip's element shows (about) the time asked of it. `exact` also refuses a picture from before a seek. */
export function mediaReady(clip: string, exact = false): boolean {
  const entry = entryOf(clip);
  if (!entry) return false;
  const { element } = entry;
  if (element.readyState < 2) return false;
  return !exact || (!element.seeking && Math.abs(element.currentTime - entry.target) < 0.05);
}

/** True when everything that should run could start now. */
export const allReady = (wanted: readonly Wanted[]): boolean =>
  wanted.every(item => !item.run || mediaFailed(item.clip) || (mediaReady(item.clip) && !mediaElement(item.clip)!.seeking));

/** How far the running recordings are from where they should be, in seconds. */
export const mediaDrift = (): number[] =>
  entries.filter(entry => entry.used === turn && !entry.element.paused).map(entry => entry.element.currentTime - entry.target);

export function releaseMedia(): void {
  runningNow = false;
  while (entries.length) drop(entries[0]);
  void context?.close().catch(() => undefined);
  context = undefined;
}
