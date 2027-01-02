/** Inspects recordings and brings safe, seekable copies into a creative. */
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { loadSharp } from '../unify/media/store';
import type { AudioContent, VideoContent } from './picture';
import type { Footage, VideoWork } from './ports';
import type { MediaInfo } from './types';
import { VideoPrograms } from './ffmpeg';

type Stream = {
  codec_type: string; width?: number; height?: number; sample_aspect_ratio?: string;
  avg_frame_rate?: string; r_frame_rate?: string; tags?: { rotate?: string };
  side_data_list?: { rotation?: number }[]; duration?: string; disposition?: { attached_pic?: number };
};
type Probe = { streams: Stream[]; format?: { duration?: string } };

export async function probe(programs: VideoPrograms, file: string, signal?: AbortSignal): Promise<{ info: MediaInfo; video?: Stream }> {
  let data: Probe;
  try {
    data = JSON.parse((await programs.run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], 'Reading the recording', { signal })).toString());
  } catch {
    if (signal?.aborted) throw new Error('Video work was stopped.');
    throw new Error('That file is not a video or sound recording Unify can read.');
  }
  // The cover of a song is a video stream too.
  const video = data.streams?.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  const sound = data.streams?.some(stream => stream.codec_type === 'audio') ?? false;
  if (!video && !sound) throw new Error('That file has no readable picture or sound.');
  const duration = Number(data.format?.duration ?? video?.duration ?? 0);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('That recording has no readable length.');
  const ratio = video?.sample_aspect_ratio?.split(':').map(Number) ?? [1, 1];
  const sar = ratio.length === 2 && ratio[0] > 0 && ratio[1] > 0 ? ratio[0] / ratio[1] : 1;
  const rotation = Number(video?.side_data_list?.find(side => side.rotation !== undefined)?.rotation ?? video?.tags?.rotate ?? 0);
  const sideways = Math.abs(rotation % 180) > 45;
  const width = Math.max(0, Math.round(sideways ? (video?.height ?? 0) : (video?.width ?? 0) * sar));
  const height = Math.max(0, Math.round(sideways ? (video?.width ?? 0) * sar : (video?.height ?? 0)));
  const rate = video?.avg_frame_rate ?? video?.r_frame_rate ?? '0/1';
  const [numerator, denominator] = rate.split('/').map(Number);
  const fps = numerator > 0 && denominator > 0 ? numerator / denominator : 0;
  return { info: { duration, width, height, fps, sound, peaks: [], peaksPerSecond: 20 }, video };
}

export async function peaksOf(programs: VideoPrograms, file: string, duration: number, signal?: AbortSignal): Promise<{ peaks: number[]; peaksPerSecond: number }> {
  const peaksPerSecond = Math.max(1, Math.min(20, Math.floor(20000 / duration)));
  const sampleRate = 8000;
  const samplesPerPart = Math.max(1, Math.round(sampleRate / peaksPerSecond));
  const peaks: number[] = [];
  let sample = 0;
  let maximum = 0;
  let odd: number | undefined;
  await programs.run('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', 'pipe:1'], 'Reading the sound', {
    signal,
    output: bytes => {
      let offset = 0;
      if (odd !== undefined && bytes.length) {
        maximum = Math.max(maximum, Math.abs((odd | bytes[0] << 8) << 16 >> 16));
        sample++;
        odd = undefined;
        offset = 1;
      }
      for (; offset + 1 < bytes.length; offset += 2) {
        maximum = Math.max(maximum, Math.abs(bytes.readInt16LE(offset)));
        if (++sample === samplesPerPart) {
          if (peaks.length < 20000) peaks.push(Math.min(255, Math.round(maximum * 255 / 32768)));
          sample = 0;
          maximum = 0;
        }
      }
      if (offset < bytes.length) odd = bytes[offset];
    },
  });
  if (sample && peaks.length < 20000) peaks.push(Math.min(255, Math.round(maximum * 255 / 32768)));
  return { peaks, peaksPerSecond };
}

function sharpImages(): any {
  const sharp = loadSharp();
  if (!sharp) throw new Error('This copy of Unify cannot draw recording pictures.');
  return sharp;
}

export async function imageAt(programs: VideoPrograms, file: string, at: number, width: number, signal?: AbortSignal): Promise<Buffer> {
  const read = (time: number): Promise<Buffer> => programs.run('ffmpeg', ['-v', 'error', '-ss', String(time), '-i', file, '-frames:v', '1', '-vf', `scale=${Math.max(2, width)}:-2`, '-q:v', '4', '-f', 'image2', '-vcodec', 'mjpeg', 'pipe:1'], 'Reading a video frame', { signal, maxOutput: 8_000_000 });
  const image = await read(Math.max(0, at));
  if (image.length) return image;
  const first = await read(0);
  if (!first.length) throw new Error('That recording has no readable picture.');
  return first;
}

export async function lookAt(programs: VideoPrograms, source: string, options: { count: number; from?: number; to?: number; signal?: AbortSignal }): Promise<Footage> {
  const { info } = await probe(programs, source, options.signal);
  const from = Math.max(0, options.from ?? 0);
  const to = Math.min(info.duration, options.to ?? info.duration);
  if (to <= from) throw new Error('Choose a part of the recording that has some length.');
  const count = Math.max(1, Math.min(32, Math.round(options.count)));
  const times = Array.from({ length: count }, (_, index) => from + (index + 0.5) * (to - from) / count);
  const loudness = info.sound ? await peaksOf(programs, source, info.duration, options.signal) : { peaks: [], peaksPerSecond: 20 };
  let sheet: Footage['sheet'];
  if (info.width) {
    const sharp = sharpImages();
    const columns = Math.min(5, count);
    const cellWidth = Math.min(304, Math.floor(1600 / columns));
    const cellHeight = Math.round(cellWidth * Math.min(1, info.height / info.width)) + 26;
    const frames: { input: Buffer; left: number; top: number }[] = [];
    for (let index = 0; index < count; index++) {
      const frame = await imageAt(programs, source, times[index], cellWidth, options.signal);
      const picture = await sharp(frame).resize({ width: cellWidth, height: cellHeight - 26, fit: 'contain', background: '#181818' }).jpeg().toBuffer();
      const left = index % columns * cellWidth;
      const top = Math.floor(index / columns) * cellHeight;
      frames.push({ input: picture, left, top });
      const label = new TextEncoder().encode(`${times[index].toFixed(2)} s`);
      const safe = [...label].map(byte => String.fromCharCode(byte)).join('');
      const svg = Buffer.from(`<svg width="${cellWidth}" height="26" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#181818"/><text x="8" y="19" font-family="sans-serif" font-size="16" fill="white">${safe}</text></svg>`);
      frames.push({ input: svg, left, top: top + cellHeight - 26 });
    }
    sheet = {
      data: await sharp({ create: { width: columns * cellWidth, height: Math.ceil(count / columns) * cellHeight, channels: 3, background: '#181818' } }).composite(frames).jpeg({ quality: 82 }).toBuffer(),
      times,
    };
  }
  const cuts: number[] = [];
  if (info.width) {
    const rate = Math.max(0.1, Math.min(10, 20000 / (to - from)));
    const width = 24;
    const height = 14;
    const size = width * height * 3;
    const data = await programs.run('ffmpeg', ['-v', 'error', '-ss', String(from), '-i', source, '-t', String(to - from), '-vf', `fps=${rate},scale=${width}:${height}`, '-an', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], 'Finding scene changes', { signal: options.signal, maxOutput: 22_000_000 });
    for (let offset = size; offset + size <= data.length; offset += size) {
      let difference = 0;
      for (let index = 0; index < size; index += 3) {
        difference += Math.abs(data[offset + index] - data[offset + index - size]);
        difference += Math.abs(data[offset + index + 1] - data[offset + index + 1 - size]);
        difference += Math.abs(data[offset + index + 2] - data[offset + index + 2 - size]);
      }
      if (difference / size > 42) cuts.push(from + offset / size / rate);
    }
  }
  const firstPeak = Math.floor(from * loudness.peaksPerSecond);
  const lastPeak = Math.ceil(to * loudness.peaksPerSecond);
  return {
    info: { duration: info.duration, width: info.width, height: info.height, fps: info.fps, sound: info.sound },
    sheet, cuts,
    loudness: loudness.peaks.slice(firstPeak, lastPeak).map(value => value / 255),
    loudnessStep: 1 / loudness.peaksPerSecond,
  };
}

export async function importMedia(programs: VideoPrograms, source: string, folder: string, options: VideoWork = {}, frameRate?: number): Promise<VideoContent | AudioContent> {
  source = resolve(source);
  const { info } = await probe(programs, source, options.signal);
  await mkdir(folder, { recursive: true });
  const id = randomUUID();
  const ext = info.width ? '.mp4' : '.m4a';
  const file = join(folder, `${id}${ext}`);
  const temporary = `${file}.part`;
  const sidecar = join(folder, `${id}.json`);
  const created: string[] = [temporary];
  try {
    let original = source;
    const sourceStats = await stat(source);
    if (sourceStats.size <= 200_000_000 && !frameRate) {
      const originalName = `${id}.original${extname(source) || '.bin'}`;
      const copied = join(folder, originalName);
      created.push(copied);
      await copyFile(source, copied);
      original = originalName;
    }
    const duration = info.duration;
    if (info.width) {
      const fps = Math.min(60, Math.max(1, Math.round(frameRate || info.fps || 30)));
      const args = ['-y', '-v', 'error', '-i', source, '-map', '0:V:0', ...(info.sound ? ['-map', '0:a:0'] : []), '-vf', `scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=${fps}`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-g', String(Math.max(1, Math.round(fps / 4))), '-keyint_min', String(Math.max(1, Math.round(fps / 4))), '-sc_threshold', '0', ...(info.sound ? ['-c:a', 'aac', '-ar', '48000', '-ac', '2'] : ['-an']), '-movflags', '+faststart', '-progress', 'pipe:1', '-f', 'mp4', temporary];
      await programs.run('ffmpeg', args, 'Bringing in the recording', { ...options, duration });
      const count = Math.max(1, Math.min(48, Math.ceil(duration * 2)));
      const width = 120;
      const height = Math.max(2, Math.round(width * info.height / info.width));
      const sharp = sharpImages();
      const pictures: { input: Buffer; left: number; top: number }[] = [];
      for (let index = 0; index < count; index++) {
        const bytes = await imageAt(programs, temporary, (index + 0.5) * duration / count, width, options.signal);
        pictures.push({ input: await sharp(bytes).resize(width, height).jpeg({ quality: 70 }).toBuffer(), left: index * width, top: 0 });
      }
      const stripFile = `${id}.strip.jpg`;
      const stripTemporary = join(folder, `${stripFile}.part`);
      created.push(stripTemporary);
      await sharp({ create: { width: count * width, height, channels: 3, background: '#000' } }).composite(pictures).jpeg({ quality: 80 }).toFile(stripTemporary);
      await rename(stripTemporary, join(folder, stripFile));
      created.push(join(folder, stripFile));
      info.strip = { file: `media/${stripFile}`, count, width, height };
    } else {
      await programs.run('ffmpeg', ['-y', '-v', 'error', '-i', source, '-vn', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '192k', '-progress', 'pipe:1', '-f', 'mp4', temporary], 'Bringing in the sound', { ...options, duration });
    }
    if (info.sound) Object.assign(info, await peaksOf(programs, temporary, duration, options.signal));
    await rename(temporary, file);
    created.push(file);
    const tempJson = `${sidecar}.part`;
    created.push(tempJson);
    await writeFile(tempJson, JSON.stringify({ ...info, original }));
    created.push(sidecar);
    await rename(tempJson, sidecar);
    options.onProgress?.(1);
    return info.width
      ? { type: 'video', file: `media/${id}.mp4`, duration, width: info.width, height: info.height, sound: info.sound }
      : { type: 'audio', file: `media/${id}.m4a`, duration };
  } catch (error) {
    await Promise.all(created.map(path => unlink(path).catch(() => {})));
    throw error;
  }
}

export async function importFrames(programs: VideoPrograms, frames: string, fps: number, folder: string, options: VideoWork = {}): Promise<VideoContent> {
  const files = (await readdir(frames)).filter(file => /^\d{6}\.jpg$/i.test(file)).sort();
  if (!files.length || !Number.isFinite(fps) || fps <= 0 || fps > 60) throw new Error('The frames need numbered JPG pictures and a frame rate up to 60.');
  for (let index = 0; index < files.length; index++) if (Number(files[index].slice(0, 6)) !== index) throw new Error('The numbered frames must start at 000000 and have no gaps.');
  await mkdir(folder, { recursive: true });
  const original = join(folder, `${randomUUID()}.original.mp4`);
  let imported = false;
  try {
    await programs.run('ffmpeg', ['-y', '-v', 'error', '-framerate', String(fps), '-i', join(frames, `%06d${extname(files[0])}`), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-f', 'mp4', `${original}.part`], 'Making the recording from frames', options);
    await rename(`${original}.part`, original);
    const content = await importMedia(programs, original, folder, options, fps) as VideoContent;
    imported = true;
    return content;
  } finally {
    await unlink(`${original}.part`).catch(() => {});
    // Its sidecar points to this high-quality original. The proxy is only for playback.
    if (!imported) await unlink(original).catch(() => {});
  }
}

export async function readInfo(media: string): Promise<MediaInfo> {
  const sidecar = media.replace(/\.(mp4|m4a)$/i, '.json');
  try { return JSON.parse(await readFile(sidecar, 'utf8')) as MediaInfo; }
  catch { throw new Error('That recording has no saved details. Bring it in again.'); }
}

export async function originalOf(media: string): Promise<string> {
  try {
    const info = JSON.parse(await readFile(media.replace(/\.(mp4|m4a)$/i, '.json'), 'utf8')) as MediaInfo & { original?: string };
    const original = info.original ? (isAbsolute(info.original) ? info.original : join(dirname(media), info.original)) : media;
    await stat(original);
    return original;
  } catch { return media; }
}
