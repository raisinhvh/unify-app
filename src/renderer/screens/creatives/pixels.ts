/**
 * Turns the picture into pixels for one canvas: loads the layer files, sends the newest state to the worker and hands
 * back what it made. One drawing is on its way at a time and only the newest waits behind it, so it never falls behind.
 * While something moves it draws coarser when the full size would be too slow, and sharpens when it rests.
 *
 * A video (createVideoScreen) takes its recordings' pictures from the player. While it moves and holds nothing but what
 * a canvas can do, it is drawn right here; otherwise, and always once it rests, the worker composes it.
 */
import { onCleanup } from 'solid-js';
import type { BlendMode, Layer, Picture } from '@engine/creatives/picture';
import type { Moment } from '@engine/creatives/timeline';
import { onCreativePush } from './adapter';
import ComposeWorker from './compose.worker?worker';
import type { FromComposer, ToComposer } from './compose.worker';
import { loadImage } from './images';
import { mediaElement, mediaFailed, mediaReady, onPicture } from './playerMedia';

/** Layer files are loaded no larger than this, and the picture is not drawn larger either. */
export const longestSide = 1_600;
const mostFiles = 40;
/** Share of the full size while something moves. */
const coarseness = [1, 0.75, 0.5, 0.35];
/** ms a drawing may take before the next one is coarser, and below which it may be finer. */
const tooSlow = 34;
const quick = 11;
/** Backs up the animation frame, which covered windows do not get. */
const frameFallback = 80;
/** A file that did not load is asked for again after this. */
const retryTime = 3_000;

export interface DrawState {
  picture: Picture;
  format: { width: number; height: number };
  /** Full size in pixels. */
  width: number;
  height: number;
  /** Something is moving. */
  busy: boolean;
}

type FileState = 'loading' | 'ready' | 'failed';

/** Recordings are not pictures the engine can send. */
const isPictureFile = (file: string): boolean => !file.startsWith('media/');

export const filesOf = (picture: Picture): string[] => [...new Set(
  picture.layers.flatMap(layer => (layer.content.type === 'fill' || !isPictureFile(layer.content.file) ? [] : [layer.content.file])),
)];

export function createComposer(options: {
  id: string;
  state: () => DrawState | undefined;
  onDrawn: (image: ImageData) => void;
}): { refresh: () => void } {
  const worker = new ComposeWorker();
  const files = new Map<string, FileState>();
  let coarse = 0;
  let drawing = false;
  let wanted = false;
  let frame = 0;
  let fallback = 0;
  let ended = false;

  const post = (message: ToComposer) => worker.postMessage(message);

  const need = (file: string): FileState => {
    const state = files.get(file);
    if (state) return state;
    files.set(file, 'loading');
    loadImage({ id: options.id, file, longSide: longestSide })
      .then(url => {
        if (!ended) post({ type: 'file', file, url });
      })
      .catch(() => fail(file));
    return 'loading';
  };

  const fail = (file: string) => {
    files.set(file, 'failed');
    window.setTimeout(() => {
      if (files.get(file) === 'failed') files.delete(file);
    }, retryTime);
    refresh();
  };

  const tidy = (used: readonly string[]) => {
    for (const [file, state] of files) {
      if (files.size <= mostFiles) return;
      if (state !== 'ready' || used.includes(file)) continue;
      files.delete(file);
      post({ type: 'forget', file });
    }
  };

  const draw = () => {
    cancelAnimationFrame(frame);
    window.clearTimeout(fallback);
    frame = 0;
    if (ended || drawing) return;
    const state = options.state();
    if (!state?.width) return;
    const used = filesOf(state.picture);
    // Every layer at once, or a picture without one of them would flash by.
    if (used.map(need).includes('loading')) return;
    tidy(used);
    wanted = false;
    drawing = true;
    const share = state.busy ? coarseness[coarse] : 1;
    post({
      type: 'draw',
      picture: state.picture,
      format: state.format,
      width: Math.max(1, Math.round(state.width * share)),
      height: Math.max(1, Math.round(state.height * share)),
    });
  };

  const schedule = () => {
    if (frame || ended) return;
    frame = requestAnimationFrame(draw);
    fallback = window.setTimeout(draw, frameFallback);
  };

  /** The picture, its size or the pace changed. */
  function refresh(): void {
    wanted = true;
    if (!drawing) schedule();
  }

  worker.onmessage = ({ data: message }: MessageEvent<FromComposer>) => {
    if (message.type === 'file') {
      if (message.ok) {
        files.set(message.file, 'ready');
        refresh();
      } else {
        fail(message.file);
      }
      return;
    }
    drawing = false;
    const busy = options.state()?.busy;
    if (message.type === 'drawn') {
      if (busy && message.took > tooSlow && coarse < coarseness.length - 1) coarse += 1;
      if (busy && message.took < quick && coarse > 0) coarse -= 1;
      options.onDrawn(new ImageData(new Uint8ClampedArray(message.data), message.width, message.height));
    } else {
      console.warn('The picture could not be composed', message.message);
    }
    if (wanted) schedule();
  };

  // New pixels are fetched while the agent's highlight is still on its way to the layer.
  const stopListening = onCreativePush(push => {
    if (push.type !== 'creativeEdited' || push.id !== options.id) return;
    for (const change of push.changes) {
      const content = change.do === 'add' ? change.layer.content : change.do === 'content' ? change.content : undefined;
      if (content && content.type !== 'fill' && isPictureFile(content.file)) need(content.file);
    }
  });

  onCleanup(() => {
    ended = true;
    stopListening();
    cancelAnimationFrame(frame);
    window.clearTimeout(fallback);
    worker.terminate();
  });

  return { refresh };
}

/* Video ------------------------------------------------------------------------------------------------------ */

/** What a canvas blends the way the composer does. */
const canvasBlends: Partial<Record<BlendMode, GlobalCompositeOperation>> = {
  normal: 'source-over',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  softLight: 'soft-light',
  add: 'lighter',
};

const visible = (layer: Layer): boolean => !layer.hidden && layer.opacity > 0 && layer.content.type !== 'audio';

const plain = (picture: Picture): boolean => !picture.effects.some(effect => effect.on)
  && picture.layers.every(layer => !visible(layer)
    || (canvasBlends[layer.blend] !== undefined && !layer.effects.some(effect => effect.on)));

export interface VideoState {
  moment: Moment;
  frame: number;
  format: { width: number; height: number };
  /** Full size in pixels. */
  width: number;
  height: number;
  /** Playing, scrubbing or something is moving. */
  moving: boolean;
  /** Every layer picture of the video, loaded before its clip comes. */
  files: string[];
}

type Still = ImageBitmap | 'loading' | 'failed';

interface Part {
  layer: Layer;
  source: ImageBitmap | HTMLVideoElement | undefined;
}

const sizeOf = (source: ImageBitmap | HTMLVideoElement) => source instanceof HTMLVideoElement
  ? { width: source.videoWidth, height: source.videoHeight }
  : { width: source.width, height: source.height };

function paintLayer(context: CanvasRenderingContext2D, { layer, source }: Part, scale: number): void {
  const { placement, crop, content } = layer;
  const width = placement.width * scale;
  const height = placement.height * scale;
  context.save();
  context.globalAlpha = Math.min(1, layer.opacity);
  context.globalCompositeOperation = canvasBlends[layer.blend] ?? 'source-over';
  context.translate(placement.x * scale, placement.y * scale);
  context.rotate(placement.rotation * Math.PI / 180);
  if (placement.flip) context.scale(-1, 1);
  if (content.type === 'fill') {
    const angle = content.angle * Math.PI / 180;
    const alongX = -Math.sin(angle);
    const alongY = Math.cos(angle);
    const reach = (Math.abs(width * alongX) + Math.abs(height * alongY)) / 2;
    const gradient = context.createLinearGradient(-alongX * reach, -alongY * reach, alongX * reach, alongY * reach);
    gradient.addColorStop(0, content.color);
    gradient.addColorStop(1, content.to ?? content.color);
    context.fillStyle = gradient;
    context.fillRect(-width / 2, -height / 2, width, height);
  } else if (source) {
    const full = sizeOf(source);
    const shownWidth = full.width * (1 - crop.left - crop.right);
    const shownHeight = full.height * (1 - crop.top - crop.bottom);
    if (shownWidth > 0 && shownHeight > 0) {
      context.drawImage(source, full.width * crop.left, full.height * crop.top, shownWidth, shownHeight,
        -width / 2, -height / 2, width, height);
    }
  }
  context.restore();
}

/** A copy of the recording's picture, no larger than it shows. */
function snapshot({ layer, source }: Part, scale: number): Promise<ImageBitmap> {
  const video = source as HTMLVideoElement;
  const { placement, crop } = layer;
  const share = Math.min(1, Math.max(
    placement.width * scale / Math.max(1, video.videoWidth * (1 - crop.left - crop.right)),
    placement.height * scale / Math.max(1, video.videoHeight * (1 - crop.top - crop.bottom)),
  ));
  return createImageBitmap(video, {
    resizeWidth: Math.max(1, Math.round(video.videoWidth * share)),
    resizeHeight: Math.max(1, Math.round(video.videoHeight * share)),
    resizeQuality: 'medium',
  });
}

export function createVideoScreen(options: {
  id: string;
  canvas: () => HTMLCanvasElement;
  state: () => VideoState | undefined;
  onDrawn: () => void;
}): { refresh: () => void } {
  const worker = new ComposeWorker();
  const stills = new Map<string, Still>();
  /** Layer files the worker has its own copy of. */
  const sent = new Map<string, FileState>();
  let coarse = 0;
  let composing = false;
  let again = false;
  let frame = 0;
  let fallback = 0;
  let ended = false;
  /** Counts what reached the canvas, so a composed picture never covers a newer one. */
  let painted = 0;
  let asked = 0;
  let drawn = 0;

  const post = (message: ToComposer, transfer: Transferable[] = []) => worker.postMessage(message, transfer);

  const load = (file: string): void => {
    stills.set(file, 'loading');
    const failed = () => {
      stills.set(file, 'failed');
      sent.delete(file);
      window.setTimeout(() => {
        if (stills.get(file) === 'failed') stills.delete(file);
      }, retryTime);
      refresh();
    };
    loadImage({ id: options.id, file, longSide: longestSide }).then(async url => {
      const image = new Image();
      image.src = url;
      await image.decode();
      const bitmap = await createImageBitmap(image);
      if (ended) return bitmap.close();
      stills.set(file, bitmap);
      sent.set(file, 'loading');
      post({ type: 'file', file, url });
    }).catch(failed);
  };

  /** The layers with what they show, or nothing while one of them is still on its way. A broken file is left out. */
  const gather = (state: VideoState, exact: boolean): Part[] | undefined => {
    const sources = new Map(state.moment.sources.map(source => [source.key, source]));
    const parts: Part[] = [];
    let waiting = false;
    for (const layer of state.moment.picture.layers) {
      if (!visible(layer)) continue;
      const { content } = layer;
      if (content.type === 'fill') {
        parts.push({ layer, source: undefined });
        continue;
      }
      if (content.type === 'audio') continue;
      const recording = sources.get(content.file);
      if (recording) {
        if (mediaFailed(recording.layer)) continue;
        if (!mediaReady(recording.layer, exact)) waiting = true;
        else parts.push({ layer, source: mediaElement(recording.layer) as HTMLVideoElement });
        continue;
      }
      const still = stills.get(content.file);
      if (still === undefined) load(content.file);
      if (still === 'failed') continue;
      if (still === undefined || still === 'loading') waiting = true;
      else parts.push({ layer, source: still });
    }
    return waiting ? undefined : parts;
  };

  const resize = (width: number, height: number) => {
    const canvas = options.canvas();
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
  };

  const done = () => {
    drawn += 1;
    if (import.meta.env.DEV) Object.assign(window, { __drawn: drawn });
    options.onDrawn();
  };

  const paint = (state: VideoState, parts: Part[]) => {
    resize(state.width, state.height);
    const context = options.canvas().getContext('2d')!;
    context.fillStyle = '#000';
    context.fillRect(0, 0, state.width, state.height);
    const scale = state.width / state.format.width;
    for (const part of parts) {
      try {
        paintLayer(context, part, scale);
      } catch {
        // One picture that cannot be drawn does not take the others along.
        context.restore();
      }
    }
    painted = ++asked;
    done();
  };

  const compose = async (state: VideoState, parts: Part[]) => {
    // The worker has to hold every layer file before it is asked to draw.
    if (parts.some(part => part.layer.content.type !== 'fill' && sent.get(part.layer.content.file) === 'loading')) return;
    composing = true;
    again = false;
    const turn = ++asked;
    const share = state.moving ? coarseness[coarse] : 1;
    const width = Math.max(1, Math.round(state.width * share));
    const height = Math.max(1, Math.round(state.height * share));
    const scale = width / state.format.width;
    const recordings = parts.filter(part => part.source instanceof HTMLVideoElement);
    const taken = await Promise.allSettled(recordings.map(part => snapshot(part, scale)));
    const sources = taken.flatMap((result, index) => {
      const { content } = recordings[index].layer;
      return result.status === 'fulfilled' && content.type === 'image' ? [{ key: content.file, bitmap: result.value }] : [];
    });
    if (ended) return;
    pending = { turn, width: state.width, height: state.height };
    post({
      type: 'draw',
      picture: state.moment.picture,
      format: state.format,
      width,
      height,
      sources,
      frame: state.frame,
    }, sources.map(source => source.bitmap));
  };

  let pending = { turn: 0, width: 0, height: 0 };
  const passing = document.createElement('canvas');

  const draw = () => {
    cancelAnimationFrame(frame);
    window.clearTimeout(fallback);
    frame = 0;
    if (ended) return;
    const state = options.state();
    if (!state?.width || !state.height) return;
    for (const file of state.files) {
      if (!stills.has(file)) load(file);
    }
    const direct = state.moving && plain(state.moment.picture);
    const parts = gather(state, !state.moving);
    // The last picture stays until this one is complete.
    if (!parts) return;
    // Nothing at the playhead is plain black and needs no composing.
    if (direct || !parts.length) paint(state, parts);
    else if (composing) again = true;
    else void compose(state, parts);
  };

  function refresh(): void {
    if (frame || ended) return;
    frame = requestAnimationFrame(draw);
    fallback = window.setTimeout(draw, frameFallback);
  }

  worker.onmessage = ({ data: message }: MessageEvent<FromComposer>) => {
    if (message.type === 'file') {
      if (message.ok) sent.set(message.file, 'ready');
      else {
        sent.delete(message.file);
        stills.set(message.file, 'failed');
      }
      refresh();
      return;
    }
    composing = false;
    const moving = options.state()?.moving;
    if (message.type === 'drawn') {
      if (moving && message.took > tooSlow && coarse < coarseness.length - 1) coarse += 1;
      if (moving && message.took < quick && coarse > 0) coarse -= 1;
      if (pending.turn > painted) {
        painted = pending.turn;
        passing.width = message.width;
        passing.height = message.height;
        passing.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(message.data), message.width, message.height), 0, 0);
        resize(pending.width, pending.height);
        options.canvas().getContext('2d')!.drawImage(passing, 0, 0, pending.width, pending.height);
        done();
      }
    } else {
      console.warn('The picture could not be composed', message.message);
    }
    if (again) refresh();
  };

  const stopListening = onPicture(refresh);

  onCleanup(() => {
    ended = true;
    stopListening();
    cancelAnimationFrame(frame);
    window.clearTimeout(fallback);
    worker.terminate();
    for (const still of stills.values()) {
      if (still instanceof ImageBitmap) still.close();
    }
  });

  return { refresh };
}
