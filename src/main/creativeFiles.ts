/**
 * The files of a creative that a screen may read: layer pictures, playback copies, their strips and what is known about
 * them. Used by the desktop's `unify-creative://` addresses (creativeProtocol.ts) and by the phone's bridge.
 */
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { unifyHome } from '../engine/unify/settings';
import { parseByteRange } from './byteRange';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MEDIA_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:mp4|m4a|strip\.jpg|json)$/i;
const LAYER_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/i;

const TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  mp4: 'video/mp4',
  m4a: 'audio/mp4',
  json: 'application/json',
};

/** A file never changes once it is written, so it may be kept for good. Any origin may read it into a canvas. */
export const CREATIVE_FILE_HEADERS = {
  'access-control-allow-origin': '*',
  'x-content-type-options': 'nosniff',
  'accept-ranges': 'bytes',
};

export interface CreativeFileAnswer {
  status: 200 | 206 | 416;
  headers: Record<string, string>;
  /** What to read from it. Missing when there is nothing to send. */
  body?: { file: string; start: number; end: number };
}

/** `path` is `<creative id>/<media or layers>/<name>`. Undefined when there is no such file. */
export async function creativeFile(path: string, rangeHeader: string | null | undefined): Promise<CreativeFileAnswer | undefined> {
  const [id, folder, name, ...rest] = path.split('/');
  if (rest.length || !name || !ID.test(id)) return undefined;
  if (!((folder === 'media' && MEDIA_NAME.test(name)) || (folder === 'layers' && LAYER_NAME.test(name)))) return undefined;
  const file = join(unifyHome(), 'creatives', id, folder, name);
  const found = await stat(file).catch(() => undefined);
  if (!found?.isFile()) return undefined;
  const { size } = found;
  const range = parseByteRange(rangeHeader, size);
  if (range === 'unsatisfiable') return { status: 416, headers: { 'content-range': `bytes */${size}` } };
  const start = range ? range.start : 0;
  const end = range ? range.end : size - 1;
  return {
    status: range ? 206 : 200,
    headers: {
      'content-type': TYPES[name.slice(name.lastIndexOf('.') + 1).toLowerCase()],
      'content-length': String(end - start + 1),
      ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
    },
    ...(size ? { body: { file, start, end } } : {}),
  };
}
