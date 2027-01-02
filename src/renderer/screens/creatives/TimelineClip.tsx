/**
 * One clip on the timeline: a line with its name, and under it what it holds. Pictures out of a recording and loudness are
 * drawn on one canvas that only covers the visible part. Both hang on the time of the recording, not on the clip's edge,
 * so they stay where they are when an end is trimmed.
 */
import { createEffect, createMemo, createSignal, onCleanup, Show, type JSX } from 'solid-js';
import type { ClipInMaking, MediaInfo } from '@engine/creatives/types';
import { hasSound, isClip, loudnessAt, type Clip } from '@engine/creatives/timeline';
import { findLayer } from './display';
import { focus } from './director';
import { select, selection } from './editor';
import { Glyph } from './glyphs';
import { thumbSource } from './hitTest';
import { createImage } from './images';
import { fileUrl, mediaInfo } from './making';
import { passageLabel, secondsText, setAskedPassage } from './timelineActions';
import { drag, dragClip, settling, type Board, type Grip } from './timelineDrag';
import { clock } from './timelineView';

/** The line with the name. */
const headHeight = 17;
const waveHeight = 13;
/** From this width on a name may end with an ellipsis; narrower it is only shown when all of it fits. */
const nameNeeds = 60;
const letterWidth = 7.3;
const headInset = 14;
const showsName = (name: string, width: number) => width >= Math.min(nameNeeds, name.length * letterWidth + headInset);
/** Narrower than this, only the right end can be taken. */
const gripsNeed = 20;
const handleNeeds = 48;

/* Files ------------------------------------------------------------------------------------------------------ */

const strips = new Map<string, Promise<HTMLImageElement>>();

function loadStrip(url: string): Promise<HTMLImageElement> {
  const known = strips.get(url);
  if (known) return known;
  const image = new Image();
  const loading = new Promise<HTMLImageElement>((resolve, reject) => {
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('The pictures of this recording could not be read'));
  });
  image.src = url;
  strips.set(url, loading);
  loading.catch(() => strips.delete(url));
  return loading;
}

/** Goes up when the app's colours change, because a canvas keeps the old ones. */
const [colors, setColors] = createSignal(0);
new MutationObserver(() => setColors(count => count + 1)).observe(document.documentElement, { attributes: true });

/** The last picture of a clip that was being made, shown until its own pictures are there. */
const lastFrames = new Map<string, string>();

/* Drawing ---------------------------------------------------------------------------------------------------- */

interface Part {
  /** Visible part of the clip, px from its left edge. */
  from: number;
  to: number;
  height: number;
  zoom: number;
}

function drawStrip(context: CanvasRenderingContext2D, image: HTMLImageElement, info: MediaInfo, clip: Clip, part: Part): void {
  const { strip } = info;
  if (!strip) return;
  const tile = part.height * strip.width / strip.height;
  const secondsPerPx = clip.time.speed / part.zoom;
  // Tiles start at whole multiples of their length in the recording.
  const tileSeconds = tile * secondsPerPx;
  const first = Math.floor((clip.time.from + part.from * secondsPerPx) / tileSeconds);
  const last = Math.ceil((clip.time.from + part.to * secondsPerPx) / tileSeconds);
  for (let index = first; index < last; index++) {
    const middle = Math.min(info.duration, (index + 0.5) * tileSeconds);
    const shown = Math.max(0, Math.min(strip.count - 1, Math.floor(middle / info.duration * strip.count)));
    const left = (index * tileSeconds - clip.time.from) / secondsPerPx;
    context.drawImage(image, shown * strip.width, 0, strip.width, strip.height, left, 0, tile + 0.5, part.height);
  }
}

const barStep = 3;
const barWidth = 2;

const loudest = new WeakMap<MediaInfo, number>();

/** The loudest moment of a recording fills the height, so a quiet one can be read as well. */
function loudestOf(info: MediaInfo): number {
  let found = loudest.get(info);
  if (found === undefined) {
    found = 1;
    for (const peak of info.peaks) found = Math.max(found, peak);
    loudest.set(info, found);
  }
  return found;
}

/** One bar for every few px, as loud as the loudest moment in it. Centred for sounds, standing for recordings. */
function drawWave(context: CanvasRenderingContext2D, info: MediaInfo, clip: Clip, part: Part, centred: boolean): void {
  if (!info.peaks.length) return;
  const secondsPerPx = clip.time.speed / part.zoom;
  const barSeconds = barStep * secondsPerPx;
  const first = Math.floor((clip.time.from + part.from * secondsPerPx) / barSeconds);
  const last = Math.ceil((clip.time.from + part.to * secondsPerPx) / barSeconds);
  const height = centred ? part.height : waveHeight;
  const full = loudestOf(info);
  context.beginPath();
  for (let index = first; index < last; index++) {
    const start = Math.floor(index * barSeconds * info.peaksPerSecond);
    const end = Math.max(start + 1, Math.floor((index + 1) * barSeconds * info.peaksPerSecond));
    let peak = 0;
    for (let at = Math.max(0, start); at < end && at < info.peaks.length; at++) peak = Math.max(peak, info.peaks[at]);
    const left = (index * barSeconds - clip.time.from) / secondsPerPx;
    const loud = loudnessAt(clip.time, Math.max(0, left / part.zoom));
    const size = Math.max(1, Math.min(1, peak / full * loud) * (height - 3));
    context.rect(left, centred ? (height - size) / 2 : part.height - size, barWidth, size);
  }
  context.fill();
}

/** The line of a fade, from silent at the bottom to its full height. */
function drawFades(context: CanvasRenderingContext2D, clip: Clip, part: Part): void {
  const { fadeIn, fadeOut, length } = clip.time;
  const line = (fromX: number, fromY: number, toX: number, toY: number) => {
    context.beginPath();
    context.moveTo(fromX, fromY);
    context.lineTo(toX, toY);
    context.stroke();
  };
  context.lineWidth = 1;
  const width = length * part.zoom;
  if (fadeIn > 0) line(0, part.height, fadeIn * part.zoom, 1);
  if (fadeOut > 0) line(width - fadeOut * part.zoom, 1, width, part.height);
}

function ClipCanvas(props: {
  creative: string;
  clip: Clip;
  zoom: number;
  width: number;
  height: number;
  from: number;
  to: number;
}): JSX.Element {
  let canvas!: HTMLCanvasElement;
  const [info, setInfo] = createSignal<MediaInfo>();
  const [image, setImage] = createSignal<HTMLImageElement>();
  const file = createMemo(() => {
    const { content } = props.clip;
    return content.type === 'video' || content.type === 'audio' ? content.file : undefined;
  });

  createEffect(() => {
    const wanted = file();
    setInfo(undefined);
    setImage(undefined);
    if (!wanted) return;
    const { creative } = props;
    mediaInfo(creative, wanted).then(async found => {
      if (file() !== wanted) return;
      setInfo(found);
      if (!found.strip) return;
      const loaded = await loadStrip(fileUrl(creative, found.strip.file));
      if (file() === wanted) setImage(loaded);
    }).catch(() => undefined);
  });

  let waiting = 0;
  onCleanup(() => cancelAnimationFrame(waiting));

  createEffect(() => {
    colors();
    const found = info();
    const strip = image();
    const { clip, height, zoom } = props;
    const from = Math.max(0, Math.min(props.width, props.from));
    const to = Math.max(from, Math.min(props.width, props.to));
    const sound = clip.content.type === 'audio';
    const loud = hasSound(clip);
    // Read here, so a change of any of them draws again.
    const { from: start, speed, length, volume, fadeIn, fadeOut } = clip.time;
    void [start, speed, length, volume, fadeIn, fadeOut];
    cancelAnimationFrame(waiting);
    waiting = requestAnimationFrame(() => {
      const density = window.devicePixelRatio || 1;
      const width = Math.ceil(to - from);
      canvas.width = Math.round(width * density);
      canvas.height = Math.round(height * density);
      canvas.style.left = `${from}px`;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      const context = canvas.getContext('2d');
      if (!context || !found || width < 1) return;
      context.scale(density, density);
      context.translate(-from, 0);
      const part = { from, to, height, zoom };
      if (strip) drawStrip(context, strip, found, clip, part);
      if (loud && !sound && found.peaks.length) {
        context.fillStyle = 'rgba(0, 0, 0, 0.55)';
        context.fillRect(from, height - waveHeight, to - from, waveHeight);
        context.fillStyle = 'rgba(255, 255, 255, 0.82)';
        drawWave(context, found, clip, part, false);
      }
      if (sound) {
        const color = getComputedStyle(canvas).color;
        context.fillStyle = color;
        context.strokeStyle = color;
        drawWave(context, found, clip, part, true);
        drawFades(context, clip, part);
      }
    });
  });

  return <canvas ref={canvas} class="timeline-clip-canvas" aria-hidden="true" />;
}

/* Clip ------------------------------------------------------------------------------------------------------- */

/** A clip narrower than this has no room for the marks of how it comes in and goes out. */
const passageRoom = 30;

export function TimelineClip(props: {
  creative: string;
  id: string;
  top: number;
  height: number;
  zoom: number;
  /** The part of the time that is drawn, px. */
  from: number;
  to: number;
  board: Board;
  onMenu: (event: MouseEvent, id: string) => void;
}): JSX.Element {
  const clip = createMemo<Clip | undefined>(previous => {
    const layer = findLayer(props.id);
    return layer && isClip(layer) ? layer : previous;
  });
  return (
    <Show when={clip()}>
      {shown => <ClipBody {...props} clip={shown()} />}
    </Show>
  );
}

function ClipBody(props: Parameters<typeof TimelineClip>[0] & { clip: Clip }): JSX.Element {
  const mine = () => (drag()?.clip === props.id ? drag() : undefined);
  const held = () => mine()?.held;
  const left = () => props.clip.time.start * props.zoom;
  const width = () => Math.max(3, props.clip.time.length * props.zoom);
  const kind = () => props.clip.content.type;
  const bodyHeight = () => props.height - headHeight;
  const madeFrame = lastFrames.get(props.id);
  onCleanup(() => lastFrames.delete(props.id));

  const thumb = createImage(() => {
    const { content } = props.clip;
    return content.type === 'image' ? thumbSource(props.creative, content.file) : undefined;
  });
  const words = () => (props.clip.content.type === 'text' ? props.clip.content.text : undefined);
  const fill = () => {
    const { content } = props.clip;
    if (content.type !== 'fill') return undefined;
    return content.to ? `linear-gradient(${180 + content.angle}deg, ${content.color}, ${content.to})` : content.color;
  };

  const press = (grip: Grip) => (event: PointerEvent) => dragClip(props.board, event, props.id, grip);
  const passageWidth = (side: 'enter' | 'leave') => {
    const passage = props.clip.time[side];
    return passage.type === 'cut' || width() < passageRoom ? 0 : Math.min(width() / 2, Math.max(12, passage.length * props.zoom));
  };
  const openPassage = (side: 'enter' | 'leave') => {
    select(props.id);
    setAskedPassage({ clip: props.id, side });
  };
  const passageTitle = (side: 'enter' | 'leave') => {
    const passage = props.clip.time[side];
    return `${side === 'enter' ? 'Comes in' : 'Goes out'}: ${passageLabel(passage.type)}, ${secondsText(passage.length)}`;
  };

  return (
    <div
      class="timeline-clip"
      classList={{
        selected: selection() === props.id,
        working: focus()?.layer === props.id,
        faint: props.clip.hidden,
        held: !!held(),
        gripped: !!mine() && !held(),
        settling: settling() === props.id,
        narrow: width() < handleNeeds,
        [kind()]: true,
      }}
      data-clip={props.id}
      role="button"
      tabindex={-1}
      aria-pressed={selection() === props.id}
      aria-label={`${props.clip.name}, ${clock(props.clip.time.start)}, ${secondsText(props.clip.time.length)}`}
      style={{
        '--at': held() ? held()!.left / props.zoom : props.clip.time.start,
        '--long': width() / props.zoom,
        '--top': `${held()?.top ?? props.top}px`,
        height: `${props.height}px`,
      }}
      onPointerDown={press('move')}
      on:contextmenu={event => props.onMenu(event, props.id)}
    >
      <div class="timeline-clip-inside">
        <span class="timeline-clip-head type-label">
          <Show when={showsName(props.clip.name, width())}>
            <span class="creative-ellipsis">{props.clip.name}</span>
            <Show when={mine()?.note}>
              <span class="timeline-clip-note">{mine()!.note}</span>
            </Show>
          </Show>
        </span>
        <span
          class="timeline-clip-body"
          style={{
            height: `${bodyHeight()}px`,
            ...(madeFrame ? { 'background-image': `url("${madeFrame}")` } : {}),
          }}
        >
          <Show when={fill()}>
            <span class="timeline-clip-fill" style={{ background: fill() }} />
          </Show>
          <Show when={words() !== undefined}>
            <span
              class="timeline-clip-words creative-ellipsis type-body"
              style={{
                'padding-left': `${Math.max(7, passageWidth('enter') + 2)}px`,
                'padding-right': `${Math.max(7, passageWidth('leave') + 2)}px`,
              }}
            >
              {words()}
            </span>
          </Show>
          <Show when={thumb()}>
            <span class="timeline-clip-picture" style={{ 'background-image': `url("${thumb()}")` }} />
          </Show>
          <Show when={kind() === 'video' || kind() === 'audio'}>
            <ClipCanvas
              creative={props.creative}
              clip={props.clip}
              zoom={props.zoom}
              width={width()}
              height={bodyHeight()}
              from={props.from - left()}
              to={props.to - left()}
            />
          </Show>
        </span>
        <PassageMark side="enter" width={passageWidth('enter')} title={passageTitle('enter')} onOpen={() => openPassage('enter')} />
        <PassageMark side="leave" width={passageWidth('leave')} title={passageTitle('leave')} onOpen={() => openPassage('leave')} />
      </div>
      <Show when={width() >= gripsNeed}>
        <span class="timeline-grip start" title="Drag to shorten or lengthen" onPointerDown={press('start')} />
      </Show>
      <span class="timeline-grip end" title="Drag to shorten or lengthen" onPointerDown={press('end')} />
      <Show when={kind() === 'audio' && width() >= handleNeeds}>
        <span
          class="timeline-fade"
          title="Drag to fade in"
          style={{ left: `${props.clip.time.fadeIn * props.zoom}px` }}
          onPointerDown={press('fadeIn')}
        />
        <span
          class="timeline-fade"
          title="Drag to fade out"
          style={{ left: `${width() - props.clip.time.fadeOut * props.zoom}px` }}
          onPointerDown={press('fadeOut')}
        />
      </Show>
    </div>
  );
}

/** A slanted edge over the part where a clip comes in or goes out. */
function PassageMark(props: { side: 'enter' | 'leave'; width: number; title: string; onOpen: () => void }): JSX.Element {
  return (
    <Show when={props.width > 0}>
      <button
        type="button"
        tabindex={-1}
        class={`timeline-passage ${props.side}`}
        style={{ width: `${props.width}px` }}
        title={props.title}
        aria-label={props.title}
        onPointerDown={event => event.stopPropagation()}
        onClick={event => {
          event.stopPropagation();
          props.onOpen();
        }}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path class="shade" d={props.side === 'enter' ? 'M0 0H100L0 100Z' : 'M100 0H0L100 100Z'} />
          <path class="line" d={props.side === 'enter' ? 'M100 0L0 100' : 'M0 0L100 100'} vector-effect="non-scaling-stroke" />
        </svg>
      </button>
    </Show>
  );
}

/* In the making ---------------------------------------------------------------------------------------------- */

/** A clip on its way: the finished share shows its newest picture, the rest stays an empty outline. */
export function MakingClip(props: {
  clip: ClipInMaking;
  top: number;
  height: number;
  zoom: number;
}): JSX.Element {
  createEffect(() => {
    if (props.clip.frame) lastFrames.set(props.clip.id, props.clip.frame);
  });
  const width = () => props.clip.time.length * props.zoom;
  const percent = () => (props.clip.done === undefined ? undefined : `${Math.round(props.clip.done * 100)}%`);
  /** As much as fits beside the name. */
  const note = () => {
    const room = (width() - headInset) / letterWidth - props.clip.name.length - 1;
    const long = [props.clip.label, percent()].filter(Boolean).join(' ');
    if (long.length <= room) return long;
    const short = percent();
    return short && room >= 4 ? short : undefined;
  };
  return (
    <div
      class="timeline-clip making"
      classList={{ endless: props.clip.done === undefined }}
      aria-label={`${props.clip.label} ${props.clip.name} ${percent() ?? ''}`}
      title={props.clip.label}
      style={{
        '--at': props.clip.time.start,
        '--long': props.clip.time.length,
        '--top': `${props.top}px`,
        '--done': props.clip.done ?? 0,
        height: `${props.height}px`,
      }}
    >
      <div class="timeline-clip-inside">
        <span class="timeline-clip-head type-label">
          <Show when={showsName(props.clip.name, width())}>
            <span class="creative-ellipsis">{props.clip.name}</span>
          </Show>
          <Show when={note()}>
            <span class="timeline-clip-note">{note()}</span>
          </Show>
        </span>
        <span class="timeline-clip-body" style={{ height: `${props.height - headHeight}px` }}>
          <span
            class="timeline-making-done"
            style={props.clip.frame ? { 'background-image': `url("${props.clip.frame}")` } : {}}
          />
          <Show when={!note() && width() >= 44}>
            <span class="timeline-making-percent type-label">{percent()}</span>
          </Show>
          <Show when={props.clip.sound}>
            <span class="timeline-making-sound"><Glyph name="sound" size={14} /></span>
          </Show>
        </span>
      </div>
    </div>
  );
}
