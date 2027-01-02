// The engine side of videos, with a fake app, a fake 3D scene and fake video tools.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCreatives } from '../dist/creatives/manager.mjs';

const NEEDS_TOOLS = 'Videos need the video tools. Install them from the Creatives screen.';

function folder(t) {
  const path = mkdtempSync(join(tmpdir(), 'unify-video-'));
  t.after(() => rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  return path;
}

const wait = ms => new Promise(done => setTimeout(done, ms));

async function until(condition, what = 'condition') {
  for (let i = 0; i < 600; i++) {
    if (await condition()) return;
    await wait(5);
  }
  assert.fail(`Timed out waiting for ${what}`);
}

const gate = () => {
  let open;
  const promise = new Promise(done => { open = done; });
  return { promise, open };
};

function solid(width, height, [red, green, blue, alpha = 255] = [80, 120, 200]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let at = 0; at < data.length; at += 4) data.set([red, green, blue, alpha], at);
  return { width, height, data };
}

const HEADER = 33;

function pictureFile({ width, height, data }) {
  const header = Buffer.alloc(HEADER);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12);
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return Buffer.concat([header, Buffer.from(data.buffer, data.byteOffset, data.byteLength)]);
}

function readPicture(file) {
  const content = readFileSync(file);
  if (content.length < HEADER || content.toString('latin1', 1, 4) !== 'PNG') return solid(64, 36);
  return solid(content.readUInt32BE(16), content.readUInt32BE(20));
}

function fakeHost() {
  const host = {
    prompts: [],
    pushes: [],
    picked: undefined,
    chats: 0,
    createChat: async () => `chat-${++host.chats}`,
    chatFolder: () => undefined,
    prompt: async (chatId, text, shown) => { host.prompts.push({ chatId, text, shown }); },
    stop: () => {},
    renameChat: () => {},
    releaseChat: () => {},
    importPicture: async (source, target) => {
      const pixels = readPicture(source);
      writeFileSync(target, pictureFile(pixels));
      return { width: pixels.width, height: pixels.height };
    },
    drawText: async (words, target) => {
      const width = Math.max(1, Math.round(words.text.length * words.size * 0.5));
      const height = Math.round(words.size);
      writeFileSync(target, pictureFile(solid(width, height, [255, 255, 255])));
      return { width, height };
    },
    readPixels: async file => readPicture(file),
    writePixels: async (pixels, target) => writeFileSync(target, pictureFile(pixels)),
    push: message => host.pushes.push(structuredClone(message)),
    pick: async () => host.picked,
    log: () => {},
  };
  return host;
}

function fakeBlender() {
  const blender = {
    sessions: [],
    framesGate: undefined,
    find: async () => ({ path: 'blender.exe' }),
    choose: async path => ({ path }),
    start: async () => {
      const closed = gate();
      const session = {
        alive: true,
        commands: [],
        close: async () => { session.alive = false; closed.open(); },
        send: async command => {
          if (!session.alive) throw new Error('Blender is not running.');
          session.commands.push(command);
          const scene = { id: 1, ok: true, subjects: [], checks: [] };
          if (command.op === 'capture') writeFileSync(command.file, 'jpeg');
          if (command.op === 'save') writeFileSync(command.blend, 'blend');
          if (command.op === 'frames') {
            mkdirSync(command.folder, { recursive: true });
            for (let index = 0; index < command.count; index++) {
              writeFileSync(join(command.folder, `${String(index).padStart(6, '0')}.jpg`), pictureFile(solid(64, 36)));
            }
            if (blender.framesGate) {
              await Promise.race([blender.framesGate.promise, closed.promise]);
              if (!session.alive) throw new Error('Blender was closed.');
            }
          }
          return scene;
        },
      };
      blender.sessions.push(session);
      return session;
    },
  };
  return blender;
}

/** Recordings are 8 s long; their bytes are made up. */
function fakeVideo() {
  const video = {
    ready: true,
    duration: 8,
    imports: [],
    stillCalls: [],
    looks: [],
    exports: [],
    importGate: undefined,
    exportGate: undefined,
    disposed: false,
    find: async () => ({ ready: video.ready, canInstall: !video.ready }),
    install: async () => { video.ready = true; return video.find(); },
    importMedia: async (source, mediaFolder, options = {}) => {
      options.onProgress?.(0.5);
      if (video.importGate) await video.importGate.promise;
      options.signal?.throwIfAborted();
      const id = randomUUID();
      const sound = /\.(mp3|wav)$/i.test(source);
      const file = `media/${id}.${sound ? 'm4a' : 'mp4'}`;
      writeFileSync(join(mediaFolder, `${id}.${sound ? 'm4a' : 'mp4'}`), 'media');
      writeFileSync(join(mediaFolder, `${id}.json`), '{}');
      video.imports.push(source);
      return sound
        ? { type: 'audio', file, duration: video.duration }
        : { type: 'video', file, width: 320, height: 180, duration: video.duration, sound: true };
    },
    importFrames: async (frames, fps, mediaFolder) => {
      const count = readdirSync(frames).filter(name => /^\d{6}\.jpg$/.test(name)).length;
      const id = randomUUID();
      writeFileSync(join(mediaFolder, `${id}.mp4`), 'media');
      return { type: 'video', file: `media/${id}.mp4`, width: 320, height: 180, duration: count / fps, sound: false };
    },
    info: async file => ({ duration: video.duration, width: 320, height: 180, fps: 30, sound: true, peaks: [], peaksPerSecond: 20, file }),
    look: async (source, options) => {
      video.looks.push({ source, ...options });
      return {
        info: { duration: 8, width: 320, height: 180, fps: 30, sound: true },
        sheet: { data: Buffer.from('sheet'), times: [1, 3, 5, 7] },
        cuts: [2.5],
        loudness: [0, 0.2, 1, 0.1, 0, 0.9],
        loudnessStep: 1,
      };
    },
    stills: async (job, frames, longSide) => {
      video.stillCalls.push({ frames: [...frames], longSide });
      return frames.map(() => solid(64, 36));
    },
    export: async (job, target, options) => {
      video.exports.push(target);
      options.onProgress(0.25);
      await wait(130);
      options.onProgress(0.5);
      if (video.exportGate) {
        await Promise.race([
          video.exportGate.promise,
          new Promise((_, reject) => {
            const stop = () => reject(new Error('stopped'));
            if (options.signal.aborted) stop();
            else options.signal.addEventListener('abort', stop, { once: true });
          }),
        ]);
      }
      writeFileSync(target, 'video');
    },
    dispose: () => { video.disposed = true; },
  };
  return video;
}

function setup(t, extra = {}) {
  const root = extra.root ?? folder(t);
  const host = fakeHost();
  const blender = fakeBlender();
  const video = fakeVideo();
  const api = createCreatives({ root, host, blender, video, mediaBase: 'media://creatives/', settleMs: 20 });
  t.after(() => api.dispose());
  const state = () => api.request({ type: 'creativesOpen' });
  const get = async id => (await state()).creatives.find(item => item.id === id);
  return { root, host, blender, video, api, state, get };
}

const draft = {
  kind: 'video',
  brief: 'A short about a golem',
  processId: '',
  format: { id: 'custom', label: 'x', width: 320, height: 180, fps: 30 },
};

async function started(t, context = setup(t)) {
  const count = context.host.prompts.length;
  const creative = await context.api.request({ type: 'creativeStart', draft });
  await until(() => context.host.prompts.length > count, 'the first prompt');
  const record = await context.get(creative.id);
  context.api.setTurn(record.chatId, 'running');
  return { context, record };
}

const call = (context, record, tool, args = {}) => context.api.callTool(record.chatId, tool, args);
const edit = (context, record, edits, label = 'Edited the video') => call(context, record, 'creative_edit', { label, edits });
const userEdit = (context, record, ...changes) => context.api.request({ type: 'creativeEdit', id: record.id, changes });
const request = (context, record, type, extra = {}) => context.api.request({ type, id: record.id, ...extra });
const clip = async (context, record, name) => (await context.get(record.id)).picture.layers.find(layer => layer.name === name);
const add = (name, color = '#204060', extra = {}) => ({ do: 'add', name, fill: { color }, ...extra });

function file(t, name, content = 'recording') {
  const path = join(folder(t), name);
  writeFileSync(path, content);
  return path;
}

const ok = result => { assert.ok(!result.isError, result.text); return result; };

test('a video starts with its own sizes and rates, and the screen learns what it needs', async t => {
  const context = setup(t);
  const open = await context.state();
  assert.deepEqual(open.video, { ready: true, canInstall: false });
  assert.equal(open.mediaBase, 'media://creatives/');
  const wrong = { ...draft, format: { id: 'custom', label: 'x', width: 321, height: 180, fps: 30 } };
  await assert.rejects(context.api.request({ type: 'creativeStart', draft: wrong }), /even sizes/);
  const rate = { ...draft, format: { ...draft.format, fps: 25 } };
  await assert.rejects(context.api.request({ type: 'creativeStart', draft: rate }), /pictures per second/);
  for (const kind of ['thumbnail', 'video']) {
    const made = join(context.root, 'styles', `for-${kind}`);
    mkdirSync(made, { recursive: true });
    writeFileSync(join(made, 'STYLE.md'), `---\nname: For ${kind}\nkind: ${kind}\n---\nDo it`);
  }
  assert.deepEqual((await context.state()).processes.map(item => [item.id, item.kind]), [['for-thumbnail', 'thumbnail'], ['for-video', 'video']]);
  await assert.rejects(context.api.request({ type: 'creativeStart', draft: { ...draft, processId: 'for-thumbnail' } }), /style/);
  const { record } = await started(t, context);
  assert.equal(record.kind, 'video');
  assert.equal(record.format.fps, 30);
});

test('clips without a start or track find their place', async t => {
  const { context, record } = await started(t);
  const footage = file(t, 'take.mp4');
  ok(await edit(context, record, [{ do: 'add', name: 'A', file: footage }]));
  ok(await edit(context, record, [{ do: 'add', name: 'B', file: footage, length: 2 }]));
  ok(await edit(context, record, [{ do: 'add', name: 'Title', text: { text: 'Go', size: 40 }, start: 1 }]));
  ok(await edit(context, record, [{ do: 'add', name: 'Music', file: file(t, 'song.mp3') }]));
  const a = (await clip(context, record, 'A')).time;
  const b = (await clip(context, record, 'B')).time;
  const title = (await clip(context, record, 'Title')).time;
  const music = await clip(context, record, 'Music');
  assert.deepEqual([a.start, a.length, a.track], [0, 8, 0]);
  assert.deepEqual([b.start, b.length, b.track], [8, 2, 0]);
  assert.deepEqual([title.start, title.length, title.track], [1, 3, 1]);
  assert.equal(music.content.type, 'audio');
  assert.deepEqual([music.time.start, music.time.track], [0, 0]);
});

test('the timeline shows a recording being brought in until the finished clip is there', async t => {
  const { context, record } = await started(t);
  context.video.importGate = gate();
  context.host.pushes.length = 0;
  const running = edit(context, record, [{ do: 'add', name: 'A', file: file(t, 'take.mp4') }]);
  await until(() => context.host.pushes.some(message => message.type === 'creativeMaking'), 'the entry');
  const entry = context.host.pushes.find(message => message.type === 'creativeMaking').clips[0];
  assert.equal(entry.label, 'Bringing in');
  assert.equal(entry.name, 'A');
  context.video.importGate.open();
  ok(await running);
  const changed = context.host.pushes.findIndex(message => message.type === 'creativeChanged'
    && message.creative.picture?.layers.some(layer => layer.name === 'A'));
  const removed = context.host.pushes.findIndex(message => message.type === 'creativeMaking' && !message.clips.length);
  assert.ok(changed >= 0 && removed > changed, `changed ${changed}, removed ${removed}`);
});

test('the user adds recordings, titles and asks about them', async t => {
  const { context, record } = await started(t);
  context.host.picked = file(t, 'take.mp4');
  const id = await request(context, record, 'creativeAddImage', { at: 2 });
  await request(context, record, 'creativeText', { text: { text: 'Hi', size: 30 }, at: 4 });
  const [first, title] = (await context.get(record.id)).picture.layers;
  assert.equal(first.id, id);
  assert.deepEqual([first.time.start, first.time.length, first.time.track], [2, 8, 0]);
  assert.deepEqual([title.time.start, title.time.length, title.time.track], [4, 3, 1]);
  const info = await request(context, record, 'creativeMedia', { file: first.content.file });
  assert.equal(info.duration, 8);
  context.video.duration = 5;
  await request(context, record, 'creativeAddImage', { layer: id });
  const replaced = (await context.get(record.id)).picture.layers[0];
  assert.deepEqual([replaced.time.start, replaced.time.length], [2, 5]);
  context.video.ready = false;
  await assert.rejects(request(context, record, 'creativeAddImage'), new RegExp(NEEDS_TOOLS.replaceAll('.', '\\.')));
});

test('times the user set stay theirs, and undo and milestones work for clips', async t => {
  const { context, record } = await started(t);
  ok(await edit(context, record, [add('A')]));
  const { id } = await clip(context, record, 'A');
  ok(await call(context, record, 'creative_milestone', { name: 'Rough' }));
  await userEdit(context, record, { do: 'set', layer: id, values: { time: { start: 5 } } });
  const refused = await edit(context, record, [{ do: 'change', layer: 'A', start: 1 }]);
  assert.ok(refused.isError, refused.text);
  assert.equal((await clip(context, record, 'A')).time.start, 5);
  await request(context, record, 'creativeUndo');
  assert.equal((await clip(context, record, 'A')).time.start, 0);
  await request(context, record, 'creativeRedo');
  assert.equal((await clip(context, record, 'A')).time.start, 5);
  ok(await call(context, record, 'creative_restore', { name: 'Rough' }));
  assert.equal((await clip(context, record, 'A')).time.start, 5);
});

test('the agent reads the clips with their problems and looks at moments', async t => {
  const { context, record } = await started(t);
  ok(await edit(context, record, [add('A'), add('B', '#402060', { start: 5 })]));
  const text = ok(await call(context, record, 'creative_picture', { at: 1 }));
  assert.match(text.text, /Nothing shows from 3 to 5 s/);
  assert.equal(text.content.filter(item => item.type === 'image').length, 1);
  const sheet = ok(await call(context, record, 'creative_picture', { sheet: true, from: 0, to: 4 }));
  assert.match(sheet.text, /Sheet, left to right/);
  assert.equal(context.video.stillCalls.at(-1).frames.length, 8);
});

test('footage is described with its pictures, cuts and loud moments', async t => {
  const { context, record } = await started(t);
  const source = file(t, 'take.mp4');
  const result = ok(await call(context, record, 'creative_footage', { file: source, from: 0, to: 8, count: 4 }));
  assert.match(result.text, /take\.mp4: 8 s, 320 x 180/);
  assert.match(result.text, /Cuts at 2\.5 s\./);
  assert.match(result.text, /Loud moments at 2 s, 5 s\./);
  assert.equal(context.video.looks[0].count, 4);
  context.video.ready = false;
  const missing = await call(context, record, 'creative_footage', { file: source });
  assert.ok(missing.isError);
  assert.match(missing.text, /Install them from the Creatives screen/);
});

test('a span of the scene becomes a clip, and rendering it again keeps what the user set', async t => {
  const { context, record } = await started(t);
  const args = { layer: 'Shot 1', label: 'Rendered the shot', first: 1, last: 6, draft: true };
  context.host.pushes.length = 0;
  ok(await call(context, record, 'creative_render', args));
  const command = context.blender.sessions[0].commands.find(item => item.op === 'frames');
  assert.deepEqual([command.first, command.count, command.scale], [1, 6, 0.5]);
  assert.equal(existsSync(command.folder), false);
  const made = await clip(context, record, 'Shot 1');
  assert.deepEqual([made.time.start, made.time.length], [0, 0.2]);
  assert.ok(context.host.pushes.some(message => message.type === 'creativeMaking' && message.clips[0]?.label === 'Rendering'));
  await userEdit(context, record, { do: 'set', layer: made.id, values: { time: { start: 3 } } });
  ok(await call(context, record, 'creative_render', { ...args, last: 12 }));
  const again = (await context.get(record.id)).picture.layers;
  assert.equal(again.length, 1);
  assert.equal(again[0].time.start, 3);
  assert.notEqual(again[0].content.file, made.content.file);
});

test('stopping the chat ends a render', async t => {
  const { context, record } = await started(t);
  context.blender.framesGate = gate();
  const running = call(context, record, 'creative_render', { layer: 'Shot', label: 'Rendered', first: 1, last: 3 });
  await until(() => context.blender.sessions[0]?.commands.some(item => item.op === 'frames'), 'the render');
  context.api.setTurn(record.chatId, 'stopped');
  const result = await running;
  assert.ok(result.isError);
  assert.match(result.text, /stopped/);
  assert.equal((await context.get(record.id)).picture?.layers.length ?? 0, 0);
  assert.ok(context.host.pushes.filter(message => message.type === 'creativeMaking').at(-1).clips.length === 0);
});

test('finishing refuses an empty video and lists its problems once', async t => {
  const { context, record } = await started(t);
  const empty = await call(context, record, 'creative_finish', { summary: 'Done' });
  assert.ok(empty.isError);
  ok(await edit(context, record, [add('A'), add('B', '#402060', { start: 5 })]));
  assert.match(ok(await call(context, record, 'creative_finish', { summary: 'Done' })).text, /Not finished yet/);
  assert.doesNotMatch(ok(await call(context, record, 'creative_finish', { summary: 'Done' })).text, /Not finished yet/);
  assert.equal(context.video.exports.length, 0);
});

test('export reports how far it is, never overwrites and can be stopped', async t => {
  const { context, record } = await started(t);
  ok(await edit(context, record, [add('A')]));
  const target = folder(t);
  context.host.picked = target;
  context.host.pushes.length = 0;
  assert.equal(await request(context, record, 'creativeExport'), target);
  await request(context, record, 'creativeExport');
  assert.equal(readdirSync(target).length, 2);
  const told = context.host.pushes.filter(message => message.type === 'creativeExporting');
  assert.equal(told[0].done, 0);
  assert.ok(told.some(message => message.done === 0.5));
  assert.equal(told.at(-1).done, undefined);

  context.video.exportGate = gate();
  const running = request(context, record, 'creativeExport');
  await until(() => context.video.exports.length === 3, 'the third export');
  await assert.rejects(request(context, record, 'creativeExport'), /already being exported/);
  await request(context, record, 'creativeStopExport');
  assert.equal(await running, undefined);
  assert.equal(readdirSync(target).length, 2);
  assert.equal(context.host.pushes.at(-1).done, undefined);
});

test('loading removes recordings no clip refers to and leftover render folders', async t => {
  const first = await started(t);
  const { context, record } = first;
  ok(await edit(context, record, [{ do: 'add', name: 'A', file: file(t, 'take.mp4') }]));
  const used = (await clip(context, record, 'A')).content.file;
  await context.api.dispose();
  assert.equal(context.video.disposed, true);
  const home = join(context.root, record.id);
  const orphan = join(home, 'media', `${randomUUID()}.mp4`);
  writeFileSync(orphan, 'x');
  mkdirSync(join(home, `render-${randomUUID()}`));
  const again = setup(t, { root: context.root });
  await again.state();
  assert.equal(existsSync(orphan), false);
  assert.equal(existsSync(join(home, used)), true);
  assert.equal(existsSync(join(home, used.replace('.mp4', '.json'))), true);
  assert.deepEqual(readdirSync(home).filter(name => name.startsWith('render-')), []);
});
