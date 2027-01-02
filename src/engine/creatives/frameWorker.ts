/** Draws video frames away from the main engine thread with the same compositor as the screen. */
import { parentPort } from 'node:worker_threads';
import { join } from 'node:path';
import { loadSharp } from '../unify/media/store';
import { compose, type Pixels } from './compose';
import { frameAt } from './timeline';
import type { VideoJob } from './ports';

interface DrawRequest {
  id: number;
  job: VideoJob;
  frame: number;
  width: number;
  height: number;
  sources: { key: string; width: number; height: number; data: Uint8ClampedArray }[];
}

const stills = new Map<string, Pixels>();
let bytesHeld = 0;

async function still(file: string): Promise<Pixels | undefined> {
  const known = stills.get(file);
  if (known) return known;
  const sharp = loadSharp() as unknown as ((file: string) => { ensureAlpha(): { raw(): { toBuffer(options: { resolveWithObject: true }): Promise<{ data: Buffer; info: { width: number; height: number } }> } } }) | undefined;
  if (!sharp) throw new Error('This copy of Unify cannot read the title pictures.');
  try {
    const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixels = { width: info.width, height: info.height, data: new Uint8ClampedArray(data) };
    const size = pixels.data.byteLength;
    if (size <= 64_000_000) {
      while (bytesHeld + size > 96_000_000 && stills.size) {
        const oldest = stills.keys().next().value!;
        bytesHeld -= stills.get(oldest)!.data.byteLength;
        stills.delete(oldest);
      }
      stills.set(file, pixels);
      bytesHeld += size;
    }
    return pixels;
  } catch { return undefined; }
}

async function draw(request: DrawRequest): Promise<Uint8ClampedArray> {
  const { job, frame, width, height } = request;
  const moment = frameAt(job.picture, frame, job.format.fps ?? 30, job.format);
  const pictures = new Map<string, Pixels>(request.sources.map(item => [item.key, item]));
  for (const layer of moment.picture.layers) {
    const content = layer.content;
    if (content.type === 'image' || content.type === 'text') {
      if (!pictures.has(content.file)) {
        const source = await still(join(job.folder, content.file));
        if (source) pictures.set(content.file, source);
      }
    }
  }
  return compose({ picture: moment.picture, format: job.format, width, height, source: file => pictures.get(file), grainSeed: frame }).data;
}

parentPort?.on('message', async (request: DrawRequest) => {
  try {
    const pixels = await draw(request);
    parentPort!.postMessage({ id: request.id, pixels }, [pixels.buffer as ArrayBuffer]);
  } catch (error) {
    parentPort!.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) });
  }
});
