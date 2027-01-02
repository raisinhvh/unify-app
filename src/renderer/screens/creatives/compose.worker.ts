/**
 * Composes the picture away from the screen's own thread, so a heavy effect never makes a drag stutter. It keeps the
 * decoded layer files, because the composer recognises a picture it has worked on by its pixels.
 */
import { compose, newComposeCache, type ComposeCache, type Pixels } from '@engine/creatives/compose';
import type { Picture } from '@engine/creatives/picture';

export type ToComposer =
  | { type: 'file'; file: string; url: string }
  | { type: 'forget'; file: string }
  | {
    type: 'draw';
    picture: Picture;
    format: { width: number; height: number };
    width: number;
    height: number;
    /** Video: its recordings' pictures at this moment, by the key the layers name, used once. */
    sources?: { key: string; bitmap: ImageBitmap }[];
    /** Video: the frame number, which moves the grain, and what tells that black lies under it. */
    frame?: number;
  };

export type FromComposer =
  | { type: 'file'; file: string; ok: boolean }
  | {
    type: 'drawn';
    width: number;
    height: number;
    data: ArrayBuffer;
    /** How long it took, for choosing the size of the next one. */
    took: number;
  }
  | { type: 'failed'; message: string };

const scope = self as unknown as {
  onmessage: (event: MessageEvent<ToComposer>) => void;
  postMessage(message: FromComposer, transfer?: Transferable[]): void;
};

const files = new Map<string, Pixels>();
/** One per size: the coarse one while something moves, and the full one. */
const caches = new Map<string, ComposeCache>();
const mostCaches = 2;

async function decode(url: string): Promise<Pixels> {
  // Not fetch: the app's content policy has no room for data URLs there.
  const comma = url.indexOf(',');
  const bytes = Uint8Array.from(atob(url.slice(comma + 1)), letter => letter.charCodeAt(0));
  const type = /^data:([^;,]+)/.exec(url)?.[1] ?? 'image/png';
  const bitmap = await createImageBitmap(new Blob([bytes], { type }));
  return read(bitmap);
}

function read(bitmap: ImageBitmap): Pixels {
  const { width, height } = bitmap;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { width, height, data: context.getImageData(0, 0, width, height).data };
}

function cacheFor(width: number, height: number): ComposeCache {
  const key = `${width}x${height}`;
  const cache = caches.get(key) ?? newComposeCache();
  caches.delete(key);
  caches.set(key, cache);
  while (caches.size > mostCaches) caches.delete(caches.keys().next().value!);
  return cache;
}

/** A video has no see through parts: what is not covered is black. */
function overBlack(data: Uint8ClampedArray): void {
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3];
    if (alpha === 255) continue;
    data[index] = data[index] * alpha / 255;
    data[index + 1] = data[index + 1] * alpha / 255;
    data[index + 2] = data[index + 2] * alpha / 255;
    data[index + 3] = 255;
  }
}

scope.onmessage = ({ data: message }) => {
  switch (message.type) {
    case 'file':
      decode(message.url).then(pixels => {
        files.set(message.file, pixels);
        scope.postMessage({ type: 'file', file: message.file, ok: true });
      }, () => scope.postMessage({ type: 'file', file: message.file, ok: false }));
      break;
    case 'forget':
      files.delete(message.file);
      break;
    case 'draw': {
      const started = performance.now();
      const { picture, format, width, height, sources = [], frame } = message;
      try {
        for (const { key, bitmap } of sources) files.set(key, read(bitmap));
        const { data } = compose({
          picture,
          format,
          width,
          height,
          source: file => files.get(file),
          cache: cacheFor(width, height),
          grainSeed: frame,
        });
        if (frame !== undefined) overBlack(data);
        scope.postMessage({
          type: 'drawn',
          width,
          height,
          data: data.buffer as ArrayBuffer,
          took: performance.now() - started,
        }, [data.buffer]);
      } catch (error) {
        scope.postMessage({ type: 'failed', message: String(error) });
      } finally {
        for (const { key } of sources) files.delete(key);
      }
      break;
    }
  }
};
