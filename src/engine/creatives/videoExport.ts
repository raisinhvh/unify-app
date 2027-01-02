/** Streams decoded recordings through bounded frame workers into one video and sound mix. */
import { Worker } from 'node:worker_threads';
import { cpus } from 'node:os';
import { once } from 'node:events';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { VideoPrograms } from './ffmpeg';
import { originalOf } from './videoImport';
import { clipsOf, firstFrame, frameAt, hasSound, videoFrames } from './timeline';
import type { Clip } from './timeline';
import type { Pixels } from './compose';
import type { VideoJob, VideoWork } from './ports';

type Source = { key: string; width: number; height: number; data: Uint8ClampedArray };

class Decoder {
  private iterator: AsyncIterator<Buffer>;
  private pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private index = -1;
  private last?: Uint8ClampedArray;
  private finished = false;
  constructor(private readonly child: ChildProcessWithoutNullStreams, private readonly frameBytes: number) {
    this.iterator = child.stdout[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
    child.stderr.on('data', () => {});
    child.stdin.end();
  }
  async at(index: number): Promise<Uint8ClampedArray> {
    while (this.index < index && !this.finished) {
      const frame = Buffer.allocUnsafe(this.frameBytes);
      let filled = 0;
      while (filled < this.frameBytes) {
        if (!this.pending.length) {
          const next = await this.iterator.next();
          if (next.done) { this.finished = true; break; }
          this.pending = next.value;
        }
        const length = Math.min(this.pending.length, this.frameBytes - filled);
        this.pending.copy(frame, filled, 0, length);
        filled += length;
        this.pending = this.pending.subarray(length);
      }
      if (filled < this.frameBytes) break;
      this.last = new Uint8ClampedArray(frame.buffer, frame.byteOffset, frame.byteLength);
      this.index++;
    }
    if (!this.last) throw new Error('The recording has no readable frames at this point.');
    return this.last;
  }
  close(): void { this.child.kill('SIGKILL'); }
}

export class DrawPool {
  private workers: Worker[];
  private pending = new Map<number, { resolve: (value: Uint8ClampedArray) => void; reject: (error: Error) => void }>();
  private count = 0;
  private cursor = 0;
  private broken?: Error;
  constructor(path: string, size: number) {
    this.workers = Array.from({ length: size }, () => {
      const worker = new Worker(path);
      worker.on('message', (reply: { id: number; pixels?: Uint8ClampedArray; error?: string }) => {
        const waiting = this.pending.get(reply.id);
        if (!waiting) return;
        this.pending.delete(reply.id);
        if (reply.error) waiting.reject(new Error(reply.error));
        else waiting.resolve(reply.pixels!);
      });
      worker.on('error', error => {
        this.broken = error;
        for (const waiting of this.pending.values()) waiting.reject(error);
        this.pending.clear();
      });
      return worker;
    });
  }
  draw(job: VideoJob, frame: number, width: number, height: number, sources: Source[]): Promise<Uint8ClampedArray> {
    if (this.broken) return Promise.reject(this.broken);
    const id = ++this.count;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.workers[this.cursor++ % this.workers.length].postMessage({ id, job, frame, width, height, sources });
    });
  }
  async close(): Promise<void> {
    for (const waiting of this.pending.values()) waiting.reject(new Error('Video work was stopped.'));
    this.pending.clear();
    await Promise.all(this.workers.map(worker => worker.terminate()));
  }
}

async function decoder(programs: VideoPrograms, job: VideoJob, clip: Clip, width: number, height: number): Promise<Decoder> {
  const content = clip.content;
  if (content.type !== 'video') throw new Error('A sound clip has no picture.');
  const file = await originalOf(join(job.folder, content.file));
  const fps = job.format.fps ?? 30;
  const args = ['-v', 'error', '-ss', String(Math.max(0, clip.time.from)), '-i', file, '-an', '-vf', `fps=${fps / clip.time.speed},scale=${width}:${height}:flags=fast_bilinear,format=rgba`, '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'];
  return new Decoder(await programs.start('ffmpeg', args), width * height * 4);
}

function dimensions(job: VideoJob, clip: Clip, width: number, height: number): { width: number; height: number } {
  const content = clip.content;
  if (content.type !== 'video') throw new Error('A sound clip has no picture.');
  return {
    width: Math.max(2, Math.min(width * 2, Math.round(content.width * width / job.format.width))),
    height: Math.max(2, Math.min(height * 2, Math.round(content.height * height / job.format.height))),
  };
}

async function soundMix(programs: VideoPrograms, job: VideoJob, duration: number, output: string, signal?: AbortSignal): Promise<boolean> {
  const clips = clipsOf(job.picture).filter(clip => !clip.hidden && hasSound(clip) && clip.time.volume > 0 && clip.time.length > 0);
  if (!clips.length) return false;
  if (clips.length > 60) {
    const groups: string[] = [];
    try {
      for (let first = 0; first < clips.length; first += 60) {
        const file = `${output}.${first}.part.m4a`;
        groups.push(file);
        const part = { ...job, picture: { ...job.picture, layers: clips.slice(first, first + 60) } };
        await soundMix(programs, part, duration, file, signal);
      }
      const layers = groups.map((file, index) => ({
        ...clips[0],
        id: `mixed-${index}`,
        content: { type: 'audio' as const, file: relative(job.folder, file), duration },
        time: { ...clips[0].time, start: 0, length: duration, from: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0 },
      }));
      await soundMix(programs, { ...job, picture: { ...job.picture, layers } }, duration, output, signal);
      return true;
    } finally {
      await Promise.all(groups.map(file => unlink(file).catch(() => {})));
    }
  }
  const args = ['-y', '-v', 'error'];
  const filters: string[] = [];
  for (let index = 0; index < clips.length; index++) {
    const clip = clips[index];
    const time = clip.time;
    const media = clip.content;
    if (media.type !== 'audio' && media.type !== 'video') continue;
    args.push('-i', await originalOf(join(job.folder, media.file)));
    let speed = Math.max(0.1, Math.min(10, time.speed));
    const tempo: number[] = [];
    while (speed > 2) { tempo.push(2); speed /= 2; }
    while (speed < 0.5) { tempo.push(0.5); speed /= 0.5; }
    tempo.push(speed);
    const steps = [`[${index}:a]atrim=start=${Math.max(0, time.from)}:duration=${time.length * time.speed}`, 'asetpts=PTS-STARTPTS', ...tempo.map(value => `atempo=${value}`), `atrim=duration=${time.length}`, 'aresample=48000', 'aformat=sample_rates=48000:channel_layouts=stereo', `volume=${time.volume}`];
    if (time.fadeIn > 0) steps.push(`afade=t=in:st=0:d=${Math.min(time.fadeIn, time.length)}:curve=tri`);
    if (time.fadeOut > 0) steps.push(`afade=t=out:st=${Math.max(0, time.length - time.fadeOut)}:d=${Math.min(time.fadeOut, time.length)}:curve=tri`);
    steps.push(`adelay=${Math.max(0, Math.round(time.start * 1000))}:all=1[a${index}]`);
    filters.push(steps.join(','));
  }
  filters.push(`${clips.map((_, index) => `[a${index}]`).join('')}amix=inputs=${clips.length}:normalize=0:dropout_transition=0,alimiter=limit=0.95,apad,atrim=duration=${duration}[mix]`);
  const graph = filters.join(';\n');
  // Only ffmpeg 7 and newer read the filters from a file, which is needed when they do not fit on a command line.
  const script = graph.length > 12_000 ? `${output}.filter` : undefined;
  try {
    if (script) await writeFile(script, graph);
    await programs.run('ffmpeg', [...args, ...(script ? ['-/filter_complex', script] : ['-filter_complex', graph]), '-map', '[mix]', '-ar', '48000', '-ac', '2', '-c:a', 'aac', '-b:a', '192k', '-f', 'mp4', output], 'Mixing the sound', { signal });
    return true;
  } finally {
    if (script) await unlink(script).catch(() => {});
  }
}

export async function drawStills(programs: VideoPrograms, workerPath: string, job: VideoJob, frames: readonly number[], longSide: number, signal?: AbortSignal, active?: Set<DrawPool>): Promise<Pixels[]> {
  const scale = Math.min(1, longSide / Math.max(job.format.width, job.format.height));
  const width = Math.max(1, Math.round(job.format.width * scale));
  const height = Math.max(1, Math.round(job.format.height * scale));
  const pool = new DrawPool(workerPath, Math.min(4, Math.max(1, frames.length)));
  active?.add(pool);
  const decoders = new Map<string, Decoder>();
  try {
    const results: Pixels[] = new Array(frames.length);
    for (const item of frames.map((frame, index) => ({ frame, index })).sort((a, b) => a.frame - b.frame)) {
      const { frame } = item;
      if (signal?.aborted) throw new Error('Video work was stopped.');
      const moment = frameAt(job.picture, frame, job.format.fps ?? 30, job.format);
      const sources: Source[] = [];
      for (const source of moment.sources) {
        const clip = clipsOf(job.picture).find(item => item.id === source.layer)!;
        const size = dimensions(job, clip, width, height);
        let decoderForClip = decoders.get(source.layer);
        if (!decoderForClip) {
          decoderForClip = await decoder(programs, job, clip, size.width, size.height);
          decoders.set(source.layer, decoderForClip);
        }
        const index = Math.max(0, Math.round((source.time - clip.time.from) * (job.format.fps ?? 30) / clip.time.speed));
        sources.push({ key: source.key, ...size, data: await decoderForClip.at(index) });
      }
      results[item.index] = { width, height, data: await pool.draw(job, frame, width, height, sources) };
    }
    return results;
  } finally {
    for (const item of decoders.values()) item.close();
    await pool.close();
    active?.delete(pool);
  }
}

export async function writeVideo(programs: VideoPrograms, workerPath: string, job: VideoJob, target: string, options: VideoWork = {}, active?: Set<DrawPool>): Promise<void> {
  if (options.signal?.aborted) throw new Error('Video work was stopped.');
  const fps = job.format.fps ?? 30;
  const count = videoFrames(job.picture, fps);
  if (!count) throw new Error('Add something to the timeline before saving a video.');
  const width = Math.ceil(job.format.width / 2) * 2;
  const height = Math.ceil(job.format.height / 2) * 2;
  const temp = `${target}.${process.pid}.part.mp4`;
  const audio = `${target}.${process.pid}.sound.m4a`;
  const combined = `${target}.${process.pid}.joined.mp4`;
  await mkdir(dirname(target), { recursive: true });
  const workers = new DrawPool(workerPath, Math.max(1, Math.min(8, cpus().length - 2)));
  active?.add(workers);
  const decoders = new Map<string, Decoder>();
  let encoder: ChildProcessWithoutNullStreams | undefined;
  const abort = (): void => {
    encoder?.kill('SIGKILL');
    for (const item of decoders.values()) item.close();
  };
  options.signal?.addEventListener('abort', abort, { once: true });
  try {
    encoder = await programs.start('ffmpeg', ['-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0', '-an', '-vf', 'scale=out_color_matrix=bt709:out_range=tv', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-movflags', '+faststart', '-f', 'mp4', temp]);
    const videoEncoder = encoder;
    let encoderError = '';
    videoEncoder.stderr.on('data', (part: Buffer) => { encoderError = (encoderError + part.toString()).slice(-3000); });
    const closed = new Promise<number | null>(resolve => videoEncoder.once('close', resolve));
    const ended = (code: number | null): Error => new Error(options.signal?.aborted
      ? 'Video work was stopped.'
      : `Saving the video failed: ${encoderError.slice(-300) || `the video encoder stopped (${code})`}`);
    const started = new Set<string>();
    const pictures = clipsOf(job.picture).filter(clip => clip.content.type === 'video');
    let previousKey = '';
    let previousFrame: Promise<Uint8ClampedArray> | undefined;
    const movingGrain = job.picture.effects.some(effect => effect.on && effect.type === 'grain' && effect.values.amount > 0);
    const assemble = async (frame: number): Promise<{ drawn: Promise<Uint8ClampedArray> }> => {
      if (options.signal?.aborted) throw new Error('Video work was stopped.');
      const moment = frameAt(job.picture, frame, fps, job.format);
      const key = movingGrain ? String(frame) : JSON.stringify([moment.picture, moment.sources.map(source => source.key)]);
      if (previousFrame && key === previousKey) return { drawn: previousFrame };
      const sources: Source[] = [];
      for (const source of moment.sources) {
        const clip = pictures.find(item => item.id === source.layer)!;
        const size = dimensions(job, clip, width, height);
        let reader = decoders.get(clip.id);
        if (!reader) {
          reader = await decoder(programs, job, clip, size.width, size.height);
          decoders.set(clip.id, reader);
        }
        const index = Math.max(0, Math.round((source.time - clip.time.from) * fps / clip.time.speed));
        sources.push({ key: source.key, ...size, data: await reader.at(index) });
        started.add(clip.id);
      }
      for (const clip of pictures) {
        if (started.has(clip.id) && frame > firstFrame(clip.time, fps) + Math.ceil((clip.time.length + 2) * fps)) {
          decoders.get(clip.id)?.close();
          decoders.delete(clip.id);
          started.delete(clip.id);
        }
      }
      previousKey = key;
      previousFrame = workers.draw(job, frame, width, height, sources);
      return { drawn: previousFrame };
    };
    // At most three raw frames can be pending; the encoder's drain signal supplies the other half of back pressure.
    const inFlight = new Map<number, Promise<Uint8ClampedArray>>();
    let preparation: Promise<unknown> = Promise.resolve();
    let next = 0;
    let lastProgress = 0;
    for (let frame = 0; frame < count; frame++) {
      while (next < count && inFlight.size < 3) {
        const frameToPrepare = next++;
        // Source reads are strictly sequential; drawing is parallel after the read completes.
        const prepared = preparation.then(() => assemble(frameToPrepare));
        preparation = prepared;
        const task = prepared.then(item => item.drawn);
        void task.catch(() => {});
        inFlight.set(frameToPrepare, task);
      }
      const pixels = await inFlight.get(frame)!;
      inFlight.delete(frame);
      if (!videoEncoder.stdin.write(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength))) {
        const waiting = new AbortController();
        try {
          await Promise.race([
            once(videoEncoder.stdin, 'drain', { signal: waiting.signal }),
            closed.then(code => { throw ended(code); }),
          ]);
        } finally {
          waiting.abort();
        }
      }
      if (Date.now() - lastProgress > 100 || frame === count - 1) {
        options.onProgress?.((frame + 1) / count * 0.85);
        lastProgress = Date.now();
      }
    }
    videoEncoder.stdin.end();
    const code = await closed;
    if (code !== 0) throw ended(code);
    const withSound = await soundMix(programs, job, count / fps, audio, options.signal);
    if (withSound) {
      await programs.run('ffmpeg', ['-y', '-v', 'error', '-i', temp, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-t', String(count / fps), '-movflags', '+faststart', '-f', 'mp4', combined], 'Saving video and sound', options);
      await rename(combined, target);
    } else await rename(temp, target);
    options.onProgress?.(1);
  } catch (error) {
    encoder?.kill('SIGKILL');
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', abort);
    for (const item of decoders.values()) item.close();
    await workers.close();
    active?.delete(workers);
    await Promise.all([temp, audio, combined].map(file => unlink(file).catch(() => {})));
  }
}
