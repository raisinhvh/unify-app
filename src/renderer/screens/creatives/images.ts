/**
 * Pictures of creatives and the covers of styles. The engine sends each one as a data URL, so the newest ones are kept here and the same
 * file is never asked for twice at once.
 *
 *   loadImage(id, file, version)            a promise of the data URL
 *   createImage(() => ({ id, file }))       an accessor that follows the picture it is asked for
 */
import { createEffect, createSignal, on, onCleanup, type Accessor } from 'solid-js';
import type { Creative, CreativeProcess } from '@engine/creatives/types';
import { creativeRequest } from './adapter';

/** Layers show a small picture each, so a full editor needs room for about a hundred. */
const cacheLimit = 180;

/** Insertion order is age: a hit moves its entry to the end. */
const cache = new Map<string, string>();
const loading = new Map<string, Promise<string>>();

export interface ImageSource {
  id: string;
  file: string;
  /** Tells versions of a file that is written again apart (the final picture). */
  version?: number;
  /** Asks for a copy no larger than this. */
  longSide?: number;
  /** `id` is a style and this is its cover; `file` is only a name for it. */
  ofStyle?: true;
}

export const imageKey = (source: ImageSource): string => `${source.id}/${source.file}/${source.version ?? 0}/${source.longSide ?? ''}`;

export function cachedImage(source: ImageSource): string | undefined {
  const key = imageKey(source);
  const url = cache.get(key);
  if (url !== undefined) {
    cache.delete(key);
    cache.set(key, url);
  }
  return url;
}

export function loadImage(source: ImageSource): Promise<string> {
  const cached = cachedImage(source);
  if (cached !== undefined) return Promise.resolve(cached);
  const key = imageKey(source);
  const running = loading.get(key);
  if (running) return running;
  const answer = source.ofStyle
    ? creativeRequest('creativeProcessCover', { id: source.id })
    : creativeRequest('creativeImage', {
      id: source.id,
      file: source.file,
      ...(source.longSide ? { longSide: source.longSide } : {}),
    });
  const request = answer
    .then(url => {
      cache.set(key, url);
      while (cache.size > cacheLimit) cache.delete(cache.keys().next().value!);
      return url;
    })
    .finally(() => loading.delete(key));
  loading.set(key, request);
  return request;
}

export function liveSource(creative: Creative): ImageSource | undefined {
  return creative.frame ? { id: creative.id, file: creative.frame } : undefined;
}

export function coverSource(style: CreativeProcess): ImageSource | undefined {
  return style.cover === undefined
    ? undefined
    : {
      id: style.id,
      file: 'style-cover',
      version: style.cover,
      ofStyle: true,
    };
}

export function finalSource(creative: Creative): ImageSource | undefined {
  return creative.final
    ? {
      id: creative.id,
      file: creative.final.file,
      version: creative.final.at,
    }
    : undefined;
}

/**
 * The data URL of the picture `source` names. While a new one loads the previous one stays. Replies are applied only
 * when they are newer than the picture on screen, so a slow reply never puts an older frame back.
 */
export function createImage(source: Accessor<ImageSource | undefined>): Accessor<string | undefined> {
  const [url, setUrl] = createSignal<string>();
  let asked = 0;
  let shown = 0;
  let owner: string | undefined;
  onCleanup(() => {
    shown = Infinity;
  });
  createEffect(on(() => {
    const current = source();
    return current && imageKey(current);
  }, () => {
    const current = source();
    if (current?.id !== owner) {
      // Another creative: its replies must not mix with the last one's.
      owner = current?.id;
      shown = asked;
      if (!current || cachedImage(current) === undefined) setUrl(undefined);
    }
    if (!current) return;
    asked += 1;
    const turn = asked;
    const cached = cachedImage(current);
    if (cached !== undefined) {
      shown = turn;
      setUrl(cached);
      return;
    }
    loadImage(current).then(next => {
      if (turn <= shown) return;
      shown = turn;
      setUrl(next);
    }).catch(() => {
      // The file may already be replaced by a newer frame; the picture on screen stays.
    });
  }));
  return url;
}
