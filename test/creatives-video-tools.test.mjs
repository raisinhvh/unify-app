import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const toolPath = process.env.CREATIVES_TEST_TOOLS ?? join(root, 'dist', 'creatives', 'videoTools.mjs');
const workerPath = process.env.CREATIVES_TEST_WORKER ?? join(root, 'dist', 'creatives-frame-worker.js');
const available = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0
  && spawnSync('ffprobe', ['-version'], { windowsHide: true }).status === 0;
const run = (program, args) => {
  const result = spawnSync(program, args, { windowsHide: true, encoding: 'utf8', maxBuffer: 8_000_000 });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
const ffmpeg = (...args) => run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args]);
const probe = file => JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]));
const time = (start, length, more = {}) => ({
  start, length, track: 0, from: 0, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0,
  enter: { type: 'cut', length: 0 }, leave: { type: 'cut', length: 0 }, keys: [], ...more,
});
const layer = (id, content, when, width = 64, height = 48) => ({
  id, name: id, content, time: when,
  placement: { x: 32, y: 24, width, height, rotation: 0, flip: false },
  crop: { left: 0, top: 0, right: 0, bottom: 0 },
  opacity: 1, blend: 'normal', hidden: false, effects: [], yours: {},
});
const job = (folder, layers) => ({
  folder, format: { id: 'test', label: 'Test', width: 64, height: 48, fps: 10 },
  picture: { layers, effects: [], yours: {}, deleted: [] },
});

// One end-to-end test keeps fixture setup and cleanup below 25 seconds on normal hardware.
test('imports, looks, draws and exports a short video with sound', { skip: !available && 'ffmpeg and ffprobe are not installed', timeout: 25000 }, async () => {
  const module = await import(pathToFileURL(toolPath).href);
  const createVideoTools = module.createVideoTools ?? module.default.createVideoTools;
  const folder = await mkdtemp(join(process.env.CREATIVES_TEST_TMP ?? tmpdir(), 'unify-creative-video-'));
  const media = join(folder, 'media');
  const layersFolder = join(folder, 'layers');
  await Promise.all([mkdir(media), mkdir(layersFolder)]);
  const tools = createVideoTools({ dataFolder: folder, workerPath, log: () => {} });
  try {
    assert.equal((await tools.find()).ready, true);
    const red = join(folder, 'red.mp4');
    const green = join(folder, 'green.mp4');
    const sound = join(folder, 'tone.wav');
    ffmpeg('-f', 'lavfi', '-i', 'color=c=red:s=64x48:r=10:d=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', red);
    ffmpeg('-f', 'lavfi', '-i', 'color=c=green:s=64x48:r=10:d=1', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', green);
    ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=550:duration=2', '-c:a', 'pcm_s16le', sound);
    const first = await tools.importMedia(red, media);
    const second = await tools.importMedia(green, media);
    const music = await tools.importMedia(sound, media);
    assert.equal(first.type, 'video');
    assert.equal(first.sound, true);
    assert.equal(second.sound, false);
    assert.equal(music.type, 'audio');
    const details = await tools.info(join(folder, first.file));
    assert.equal(details.width, 64);
    assert.ok(details.peaks.length);
    assert.ok(details.strip.count >= 1);
    await writeFile(join(folder, 'bad.bin'), Buffer.from('not a recording'));
    await assert.rejects(tools.importMedia(join(folder, 'bad.bin'), media), /not a video or sound recording/i);
    const framesFolder = join(folder, 'frames');
    await mkdir(framesFolder);
    const sharp = require('sharp');
    for (let index = 0; index < 2; index++) await sharp({ create: { width: 64, height: 48, channels: 3, background: index ? '#0000ff' : '#ffff00' } }).jpeg().toFile(join(framesFolder, `${String(index).padStart(6, '0')}.jpg`));
    const drawn = await tools.importFrames(framesFolder, 2, media);
    assert.equal(drawn.type, 'video');
    const frameInfo = await tools.info(join(folder, drawn.file));
    assert.ok(frameInfo.duration >= 0.9);
    assert.ok((await stat(frameInfo.original)).size > 0);
    const cutFile = join(folder, 'cut.mp4');
    ffmpeg('-i', red, '-i', green, '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-an', '-c:v', 'libx264', cutFile);
    const looked = await tools.look(cutFile, { count: 4 });
    assert.ok(looked.sheet.data.length > 100);
    assert.ok(looked.cuts.some(value => value > 0.7 && value < 1.3), `cuts: ${looked.cuts}`);
    const title = `layers/${randomUUID()}.png`;
    await sharp({ create: { width: 8, height: 8, channels: 4, background: '#ffffff' } }).png().toFile(join(folder, title));
    const timeline = job(folder, [
      layer('red', first, time(0, 1, { volume: 0 })),
      layer('green', second, time(1, 1, { enter: { type: 'fade', length: 0.3 } })),
      layer('title', { type: 'image', file: title, width: 8, height: 8 }, time(0.4, 0.3, { track: 2 }), 8, 8),
      layer('music', music, time(1, 0.9, { fadeIn: 0.2, fadeOut: 0.2 }), 1, 1),
    ]);
    const stills = await tools.stills(timeline, [0, 5, 16], 64);
    assert.equal(stills.length, 3);
    assert.ok(stills[0].data[0] > 200 && stills[0].data[1] < 40);
    assert.ok(stills[2].data[1] > stills[2].data[0]);
    const target = join(folder, 'finished.mp4');
    await tools.export(timeline, target);
    const done = probe(target);
    const video = done.streams.find(stream => stream.codec_type === 'video');
    assert.equal(video.width, 64);
    assert.equal(video.height, 48);
    assert.equal(Number(video.nb_frames), 20);
    assert.ok(Number(done.format.duration) >= 1.9);
    assert.ok(done.streams.some(stream => stream.codec_type === 'audio'));
    const colors = [0.15, 1.65].map(part => {
      const result = spawnSync('ffmpeg', ['-v', 'error', '-ss', String(part), '-i', target, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true });
      assert.equal(result.status, 0, result.stderr.toString());
      return [...result.stdout.subarray(0, 3)];
    });
    assert.ok(colors[0][0] > colors[0][1] + 100, `first frame: ${colors[0]}`);
    assert.ok(colors[1][1] > colors[1][0] + 50, `later frame: ${colors[1]}`);
    const volumes = [0.2, 1.4].map(part => {
      const result = spawnSync('ffmpeg', ['-v', 'error', '-ss', String(part), '-i', target, '-t', '0.1', '-vn', '-ac', '1', '-f', 's16le', 'pipe:1'], { windowsHide: true });
      assert.equal(result.status, 0, result.stderr.toString());
      const bytes = result.stdout;
      let maximum = 0;
      for (let index = 0; index + 1 < bytes.length; index += 2) maximum = Math.max(maximum, Math.abs(bytes.readInt16LE(index)));
      return maximum;
    });
    assert.ok(volumes[0] < 50 && volumes[1] > 200, `audio: ${volumes}`);
    const before = await readdir(media);
    await assert.rejects(tools.importMedia(red, media, { signal: AbortSignal.abort() }), /stopped/i);
    assert.deepEqual(await readdir(media), before);
    const abortedTarget = join(folder, 'stopped.mp4');
    await assert.rejects(tools.export(timeline, abortedTarget, { signal: AbortSignal.abort() }), /stopped/i);
    await assert.rejects(stat(abortedTarget), /ENOENT/);
  } finally { tools.dispose(); }
});
