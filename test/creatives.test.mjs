import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createCreatives } from '../dist/creatives/manager.mjs';
import { CreativeStore } from '../dist/creatives/store.mjs';
import { EFFECT_TYPES, PASSAGE_TYPES } from '../dist/creatives/picture.mjs';
import { findAssets, resolveMentions } from '../dist/creatives/assets.mjs';
import { CREATIVE_TOOLS, isCreativeTool, parseCreativeCall } from '../dist/creatives/tools.mjs';

function folder(t) {
  const path = mkdtempSync(join(tmpdir(), 'unify-creatives-'));
  t.after(() => rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  return path;
}

const wait = ms => new Promise(done => setTimeout(done, ms));

async function until(condition, what = 'condition') {
  for (let i = 0; i < 400; i++) {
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

const HEADER = 33;

/** A file of the fake host: a real PNG header followed by the raw pixels. */
function pictureFile({ width, height, data }) {
  const header = Buffer.alloc(HEADER);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12);
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return Buffer.concat([header, Buffer.from(data.buffer, data.byteOffset, data.byteLength)]);
}

function solid(width, height, [red, green, blue, alpha = 255] = [80, 120, 200]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let at = 0; at < data.length; at += 4) data.set([red, green, blue, alpha], at);
  return { width, height, data };
}

/** A render of one subject: an opaque block on a transparent background. */
function cutout({ left, top, right, bottom }) {
  const pixels = solid(256, 144, [0, 0, 0, 0]);
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) pixels.data.set([200, 90, 40, 255], (y * 256 + x) * 4);
  }
  return pixels;
}

/** Where a pixel of a layer's file ends up in the picture. */
function placed({ crop, placement }, x, y) {
  const u = ((x / 256 - crop.left) / (1 - crop.left - crop.right) - 0.5) * placement.width * (placement.flip ? -1 : 1);
  const v = ((y / 144 - crop.top) / (1 - crop.top - crop.bottom) - 0.5) * placement.height;
  const angle = placement.rotation * Math.PI / 180;
  return [
    placement.x + u * Math.cos(angle) - v * Math.sin(angle),
    placement.y + u * Math.sin(angle) + v * Math.cos(angle),
  ];
}

const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 0.01, `${what}: ${actual} is not ${expected}`);

function readFile(file) {
  const content = readFileSync(file);
  if (content.length < HEADER || content.toString('latin1', 1, 4) !== 'PNG') throw new Error('That file is not a picture.');
  const width = content.readUInt32BE(16);
  const height = content.readUInt32BE(20);
  if (content.length < HEADER + width * height * 4) return solid(width, height);
  return { width, height, data: new Uint8ClampedArray(content.subarray(HEADER, HEADER + width * height * 4)) };
}

const pixelAt = (pixels, x, y) => [...pixels.data.subarray((y * pixels.width + x) * 4, (y * pixels.width + x) * 4 + 4)];

function fakeBlender() {
  const blender = {
    sessions: [],
    log: [],
    found: { path: 'blender.exe' },
    renderSize: undefined,
    renderPixels: undefined,
    runGate: undefined,
    renderGate: undefined,
    find: async () => blender.found,
    choose: async path => ({ path }),
    start: async () => {
      let size;
      const session = {
        alive: true,
        commands: [],
        close: async () => { session.alive = false; },
        send: async command => {
          if (!session.alive) throw new Error('Blender is not running.');
          session.commands.push(command);
          const scene = { id: 1, ok: true, subjects: [
            { name: 'Floor', backdrop: true, box: { x: 0, y: 0, width: 1, height: 1 } },
            { name: 'Hero', backdrop: false, box: { x: 0.32, y: 0.2, width: 0.26, height: 0.75 } },
          ], checks: [{ id: 'c', level: 'warn', text: 'Hero is cut off.' }] };
          if (command.op === 'open') size = command;
          if (command.op === 'run') {
            blender.log.push(`run ${command.code}`);
            if (blender.runGate) await blender.runGate.promise;
            if (!session.alive || command.code === 'die') {
              session.alive = false;
              throw new Error('Blender stopped.');
            }
            if (command.code === 'fail') return { ...scene, ok: false, error: 'NameError on line 1', output: 'before' };
            const motion = ['0.jpg', '1.jpg'];
            for (const name of motion) writeFileSync(join(command.motion.folder, name), 'moving');
            return { ...scene, output: 'printed', changed: ['Hero'], motion };
          }
          if (command.op === 'capture') writeFileSync(command.file, 'jpeg');
          if (command.op === 'save') writeFileSync(command.blend, 'blend');
          if (command.op === 'render') {
            blender.log.push(`render start ${dirname(command.file)}`);
            if (blender.renderGate) await blender.renderGate.promise;
            writeFileSync(command.file, pictureFile(blender.renderPixels ?? solid(...(blender.renderSize ?? [size.width, size.height]))));
            blender.log.push(`render end ${dirname(command.file)}`);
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

function fakeHost() {
  const host = {
    prompts: [],
    pushes: [],
    stopped: [],
    renamed: [],
    picked: undefined,
    chats: 0,
    reject: false,
    createChat: async () => `chat-${++host.chats}`,
    chatFolder: () => host.folder,
    promptGate: undefined,
    prompt: async (chatId, text, shown, now = false) => {
      if (host.reject) throw new Error('No model is set up.');
      host.prompts.push({ chatId, text, shown, now });
      await host.promptGate?.promise;
    },
    stop: chatId => host.stopped.push(chatId),
    renameChat: (chatId, name) => host.renamed.push([chatId, name]),
    released: [],
    releaseChat: chatId => host.released.push(chatId),
    imported: [],
    drawn: [],
    importPicture: async (source, target, longSide) => {
      const pixels = readFile(source);
      const scale = Math.min(1, longSide / Math.max(pixels.width, pixels.height));
      const width = Math.max(1, Math.round(pixels.width * scale));
      const height = Math.max(1, Math.round(pixels.height * scale));
      host.imported.push({ source, longSide });
      writeFileSync(target, pictureFile(scale === 1 ? pixels : solid(width, height, pixelAt(pixels, 0, 0))));
      return { width, height };
    },
    drawText: async (words, target) => {
      const width = Math.max(1, Math.round(words.text.length * words.size * 0.5));
      const height = Math.round(words.size);
      host.drawn.push(words);
      writeFileSync(target, pictureFile(solid(width, height, [255, 255, 255])));
      return { width, height };
    },
    readPixels: async (file, longSide) => {
      const pixels = readFile(file);
      const scale = longSide ? Math.min(1, longSide / Math.max(pixels.width, pixels.height)) : 1;
      if (scale === 1) return pixels;
      return solid(Math.max(1, Math.round(pixels.width * scale)), Math.max(1, Math.round(pixels.height * scale)), pixelAt(pixels, 0, 0));
    },
    writePixels: async (pixels, target) => writeFileSync(target, pictureFile(pixels)),
    push: message => host.pushes.push(message),
    pick: async () => host.picked,
    log: () => {},
  };
  return host;
}

function setup(t, extra = {}) {
  const root = extra.root ?? folder(t);
  const host = fakeHost();
  const blender = fakeBlender();
  const video = { find: async () => ({ ready: false, canInstall: false }), dispose: () => {} };
  const api = createCreatives({ root, host, blender, video, mediaBase: 'media://creatives/', settleMs: 20, ...extra });
  t.after(() => api.dispose());
  const state = () => api.request({ type: 'creativesOpen' });
  const get = async id => (await state()).creatives.find(item => item.id === id);
  const status = (id, wanted) => until(async () => (await get(id))?.status === wanted, `status ${wanted}`);
  return { root, host, blender, api, state, get, status };
}

const draft = {
  kind: 'thumbnail',
  brief: 'A golem towers over a knight',
  processId: '',
  // Small, so composing in the tests is quick.
  format: { id: 'custom', label: 'x', width: 256, height: 144 },
};

async function started(context, brief = draft.brief) {
  const count = context.host.prompts.length;
  const creative = await context.api.request({ type: 'creativeStart', draft: { ...draft, brief } });
  await until(() => context.host.prompts.length > count, 'the first prompt');
  const record = await context.get(creative.id);
  context.api.setTurn(record.chatId, 'running');
  return record;
}

const stage = (context, creative, code = 'ok', label = 'Moved the camera') =>
  context.api.callTool(creative.chatId, 'creative_stage', { label, code });
const call = (context, creative, tool, args = {}) => context.api.callTool(creative.chatId, tool, args);
const note = (context, creative, text, area) => context.api.request({ type: 'creativeNote', id: creative.id, text, ...(area ? { area } : {}) });
const noteNow = (context, creative, text) => context.api.request({ type: 'creativeNote', id: creative.id, text, mode: 'now' });
const end = (context, creative, state = 'ended') => context.api.setTurn(creative.chatId, state);
const count = (text, part) => text.split(part).length - 1;

/** A picture file made by the agent outside the creative's folder. */
function picture(t, width = 64, height = 36, color = [200, 40, 40]) {
  const file = join(folder(t), 'draft.png');
  writeFileSync(file, pictureFile(solid(width, height, color)));
  return file;
}

const edit = (context, creative, edits, label = 'Edited the picture', extra = {}) =>
  call(context, creative, 'creative_edit', { label, edits, ...extra });
const userEdit = (context, creative, ...changes) => context.api.request({ type: 'creativeEdit', id: creative.id, changes });
const fill = (name, color = '#204060', extra = {}) => ({ do: 'add', name, fill: { color }, ...extra });
const layerOf = async (context, creative, name) => (await context.get(creative.id)).picture.layers.find(layer => layer.name === name);
const names = async (context, creative) => (await context.get(creative.id)).picture.layers.map(layer => layer.name);
const frameOf = async (context, creative) => readFile(join(context.root, creative.id, (await context.get(creative.id)).frame));

test('start answers at once, then prompts without opening Blender', async t => {
  const context = setup(t);
  await context.state();
  const answer = await context.api.request({ type: 'creativeStart', draft: { ...draft, format: { id: 'wide', label: 'x', width: 1, height: 1 } } });
  assert.equal(answer.status, 'starting');
  assert.equal(answer.name, 'A golem towers over a');
  assert.deepEqual([answer.format.width, answer.format.height], [1920, 1080]);
  await until(() => context.host.prompts.length === 1);
  await context.status(answer.id, 'working');
  const record = await context.get(answer.id);
  assert.equal(record.frame, undefined);
  assert.equal(record.revision, 0);
  assert.equal(context.blender.sessions.length, 0);
  assert.equal(record.steps.length, 0);
  assert.match(context.host.prompts[0].text, /A golem towers over a knight/);
  assert.ok(context.api.ownsChat(record.chatId));
  assert.ok(context.host.pushes.some(message => message.type === 'creativeChanged'));
  await stage(context, record);
  const { frame, scene } = await context.get(answer.id);
  assert.equal(scene, true);
  assert.match(frame, /^frames\/[\w-]+\.jpg$/);
  assert.match(await context.api.request({ type: 'creativeImage', id: answer.id, file: frame }), /^data:image\/jpeg;base64,/);
});

test('bad drafts are refused and a failed start says why', async t => {
  const context = setup(t);
  const request = value => context.api.request({ type: 'creativeStart', draft: { ...draft, ...value } });
  await assert.rejects(request({ brief: '  ' }), /what you want/);
  await assert.rejects(request({ format: { id: 'custom', width: 129, height: 200 } }), /even sizes/);
  await assert.rejects(request({ processId: 'nope' }), /style/);
  await assert.rejects(request({ project: { name: 'x', path: join(context.root, 'missing') } }), /project folder/);
  await assert.rejects(context.api.request({ type: 'creativePause', id: 'nope' }), /no longer exists/);
  context.host.reject = true;
  const creative = await request({});
  await context.status(creative.id, 'error');
  assert.match((await context.get(creative.id)).problem, /No model is set up/);
  context.host.reject = false;
  await context.api.request({ type: 'creativeResume', id: creative.id });
  await context.status(creative.id, 'working');
  assert.equal(context.host.prompts.length, 1);
});

test('a stage adds a step with a frame, and a failing script still does', async t => {
  const context = setup(t);
  const creative = await started(context);
  const good = await stage(context, creative);
  assert.ok(!good.isError);
  assert.match(good.text, /printed/);
  assert.match(good.text, /Hero: 32% to 58% across, 20% to 95% down/);
  assert.match(good.text, /Warning: Hero is cut off/);
  assert.equal(good.content[1].type, 'image');
  const bad = await stage(context, creative, 'fail', 'Added a sword');
  assert.ok(bad.isError);
  assert.match(bad.text, /NameError on line 1/);
  assert.equal(bad.content[1].mimeType, 'image/jpeg');
  const record = await context.get(creative.id);
  assert.deepEqual(record.steps.map(step => [step.label, Boolean(step.failed)]), [['Moved the camera', false], ['Added a sword', true]]);
  assert.equal(record.revision, 2);
  assert.equal(record.now, undefined);
  assert.equal(record.frame, record.steps[1].frame);
  assert.ok(existsSync(join(context.root, creative.id, 'scene.blend')));
  assert.ok((await call(context, creative, 'creative_stage', { label: 'x' })).isError);
  assert.ok((await context.api.callTool('other', 'creative_look', {})).isError);

  const look = await call(context, creative, 'creative_look', { small: true, view: 'top' });
  assert.equal(look.content[1].type, 'image');
  assert.equal(context.blender.sessions[0].commands.at(-1).longSide, 256);
  assert.equal((await context.get(creative.id)).revision, 2);
  assert.ok(!readdirSync(join(context.root, creative.id)).some(name => name.startsWith('look-')));
});

test('notes are attached to the next result once', async t => {
  const context = setup(t);
  const creative = await started(context);
  await stage(context, creative);
  await note(context, creative, 'Make the hero bigger', { x: 0.4, y: 0.4, width: 0.1, height: 0.1 });
  assert.equal(context.host.prompts.length, 1);
  const first = await call(context, creative, 'creative_look');
  assert.match(first.text, /Make the hero bigger/);
  assert.match(first.text, /it covers Hero, Floor/);
  assert.equal(first.content.at(-1).type, 'text');
  const second = await stage(context, creative);
  assert.doesNotMatch(second.text, /Make the hero bigger/);
  const record = await context.get(creative.id);
  assert.equal(record.steps.at(-1).fromNote, true);
  assert.equal(record.steps[0].fromNote, undefined);
  assert.equal(record.notes[0].delivered, true);
});

test('parallel results never carry the same note twice', async t => {
  const context = setup(t);
  const creative = await started(context);
  await note(context, creative, 'Redder sky');
  const results = await Promise.all([stage(context, creative), call(context, creative, 'creative_look')]);
  assert.equal(results.reduce((sum, result) => sum + count(result.text, 'Redder sky'), 0), 1);
});

test('a note while idle is sent as a prompt and resumes', async t => {
  const context = setup(t);
  const creative = await started(context);
  await context.api.request({ type: 'creativePause', id: creative.id });
  assert.equal((await context.get(creative.id)).status, 'paused');
  assert.deepEqual(context.host.stopped, [creative.chatId]);
  end(context, creative, 'stopped');
  await wait(50);
  await note(context, creative, 'Try again with fog');
  await until(() => context.host.prompts.length === 2);
  await until(async () => (await context.get(creative.id)).notes[0].delivered);
  assert.match(context.host.prompts[1].text, /Try again with fog/);
  assert.equal((await context.get(creative.id)).status, 'working');
});

test('notes left when the turn ends are sent, and a rejected prompt keeps them', async t => {
  const context = setup(t);
  const creative = await started(context);
  await note(context, creative, 'Lower the camera');
  context.host.reject = true;
  end(context, creative);
  await context.status(creative.id, 'error');
  let record = await context.get(creative.id);
  assert.equal(record.notes[0].delivered, false);
  assert.match(record.problem, /No model/);
  context.host.reject = false;
  await context.api.request({ type: 'creativeResume', id: creative.id });
  await until(() => context.host.prompts.length === 2);
  assert.equal(count(context.host.prompts[1].text, 'Lower the camera'), 1);
  await until(async () => (await context.get(creative.id)).notes[0].delivered);
  assert.doesNotMatch((await call(context, creative, 'creative_look')).text, /Lower the camera/);
});

test('pause and resume', async t => {
  const context = setup(t);
  const creative = await started(context);
  await note(context, creative, 'Waiting note');
  await context.api.request({ type: 'creativePause', id: creative.id });
  end(context, creative, 'stopped');
  await wait(60);
  assert.equal(context.host.prompts.length, 1, 'a pause is not undone by a waiting note');
  await context.api.request({ type: 'creativeResume', id: creative.id });
  await until(() => context.host.prompts.length === 2);
  assert.match(context.host.prompts[1].text, /Continue this creative/);
  assert.match(context.host.prompts[1].text, /Waiting note/);
});

test('a note for now takes the place of the running step', async t => {
  const context = setup(t);
  const creative = await started(context);
  await note(context, creative, 'For later');
  assert.equal(context.host.prompts.length, 1);
  await noteNow(context, creative, 'Wrong character');
  await until(() => context.host.prompts.length === 2);
  const { text, now } = context.host.prompts[1];
  assert.equal(now, true);
  assert.match(text, /For later[\s\S]*Wrong character/);
  await until(async () => (await context.get(creative.id)).notes.every(item => item.delivered));

  await context.api.request({ type: 'creativePause', id: creative.id });
  assert.ok((await context.get(creative.id)).notes.every(item => !item.delivered), 'the agent never read them');
  await context.api.request({ type: 'creativeResume', id: creative.id });
  await until(() => context.host.prompts.length === 3);
  assert.match(context.host.prompts[2].text, /Wrong character/);
});

test('a note for now that the agent started on is not handed over again', async t => {
  const context = setup(t);
  const creative = await started(context);
  await noteNow(context, creative, 'Wrong character');
  await until(() => context.host.prompts.length === 2);
  await until(async () => (await context.get(creative.id)).notes[0].delivered);
  context.api.setTurn(creative.chatId, 'running');
  await context.api.request({ type: 'creativePause', id: creative.id });
  assert.equal((await context.get(creative.id)).notes[0].delivered, true);
});

test('stopping works while the turn is starting, and when it already says paused', async t => {
  const context = setup(t);
  const creative = await started(context);
  await context.api.request({ type: 'creativePause', id: creative.id });
  context.host.promptGate = gate();
  await context.api.request({ type: 'creativeResume', id: creative.id });
  await until(() => context.host.prompts.length === 2);
  await context.api.request({ type: 'creativePause', id: creative.id });
  const before = context.host.stopped.length;
  context.host.promptGate.open();
  await until(() => context.host.stopped.length === before + 1, 'the late turn to be stopped');
  assert.equal((await context.get(creative.id)).status, 'paused');
  await context.api.request({ type: 'creativePause', id: creative.id });
  assert.equal(context.host.stopped.length, before + 2);
});

test('clearing the context of a working creative briefs the fresh agent at once', async t => {
  const context = setup(t);
  const creative = await started(context);
  await note(context, creative, 'Redder sky');
  await stage(context, creative);
  let cleared = 0;
  await context.api.clearContext(creative.chatId, async () => { cleared++; });
  assert.equal(cleared, 1);
  assert.equal(context.host.stopped.length, 1);
  await until(() => context.host.prompts.length === 2);
  const { text, chatId } = context.host.prompts[1];
  assert.equal(chatId, creative.chatId);
  assert.match(text, /A golem towers over a knight[\s\S]*Redder sky[\s\S]*Continue this creative/);
  await until(async () => !(await context.get(creative.id)).cleared);
  assert.equal(await context.api.message(creative.chatId, { text: 'Hello' }), false);
});

test('a paused creative with a cleared context briefs its agent with the next message, also after a reload', async t => {
  const context = setup(t);
  const creative = await started(context);
  await stage(context, creative);
  await context.api.request({ type: 'creativePause', id: creative.id });
  await context.api.clearContext(creative.chatId, async () => {});
  await wait(40);
  assert.equal(context.host.prompts.length, 1);
  await context.api.dispose();

  const again = setup(t, { root: context.root });
  assert.equal((await again.get(creative.id)).cleared, true);
  assert.equal(await again.api.message(creative.chatId, { text: 'Add fog' }), true);
  await until(() => again.host.prompts.length === 1);
  assert.match(again.host.prompts[0].text, /golem[\s\S]*Add fog/);
  assert.equal(again.host.prompts[0].shown, 'Add fog');
  await until(async () => !(await again.get(creative.id)).cleared);
});

test('files on a note are saved and the agent is told where', async t => {
  const context = setup(t);
  context.host.folder = folder(t);
  const creative = await started(context);
  const send = files => context.api.request({ type: 'creativeNote', id: creative.id, text: '', files });
  await assert.rejects(send([]), /Write the note/);
  await assert.rejects(send([{ name: 'x.png', mimeType: 'image/png', data: '' }]), /empty/);
  await send([{ name: '../look at this.png', mimeType: 'image/png', data: Buffer.from('hi').toString('base64') }]);
  const [{ files: [file] }] = (await context.get(creative.id)).notes;
  assert.equal(file.name, 'look at this.png');
  assert.equal(dirname(file.path), join(context.host.folder, 'attachments'));
  assert.equal(readFileSync(file.path, 'utf8'), 'hi');
  assert.ok((await call(context, creative, 'creative_edit', { label: 'x', edits: [fill('Sky')] })).text.includes(file.path));
});

test('an unfinished end continues once, then pauses', async t => {
  const context = setup(t);
  const creative = await started(context);
  end(context, creative);
  await until(() => context.host.prompts.length === 2);
  context.api.setTurn(creative.chatId, 'running');
  end(context, creative);
  await context.status(creative.id, 'paused');
  assert.match((await context.get(creative.id)).problem, /stopped before it finished/);
  assert.equal(context.host.prompts.length, 2);
});

test('a new step earns another automatic continue', async t => {
  const context = setup(t);
  const creative = await started(context);
  end(context, creative);
  await until(() => context.host.prompts.length === 2);
  context.api.setTurn(creative.chatId, 'running');
  await stage(context, creative);
  end(context, creative);
  await until(() => context.host.prompts.length === 3);
});

test('an end followed at once by running is not believed; waiting shows', async t => {
  const context = setup(t);
  const creative = await started(context);
  end(context, creative);
  context.api.setTurn(creative.chatId, 'running');
  await wait(60);
  assert.equal(context.host.prompts.length, 1);
  assert.equal((await context.get(creative.id)).status, 'working');
  context.api.setWaiting(creative.chatId, 'Which knight?');
  assert.deepEqual([(await context.get(creative.id)).status, (await context.get(creative.id)).problem], ['waiting', 'Which knight?']);
  context.api.setWaiting(creative.chatId, undefined);
  assert.equal((await context.get(creative.id)).status, 'working');
});

test('finish needs a visible layer and composes the final picture', async t => {
  const context = setup(t);
  const creative = await started(context);
  assert.match((await call(context, creative, 'creative_finish', { summary: 'done' })).text, /no visible layer/);
  await edit(context, creative, [fill('Sky', '#204060', { hidden: true })]);
  assert.ok((await call(context, creative, 'creative_finish', { summary: 'done' })).isError);
  await edit(context, creative, [{ do: 'change', layer: 'Sky', hidden: false }]);
  assert.ok(!(await call(context, creative, 'creative_finish', { summary: 'done' })).isError);
  const record = await context.get(creative.id);
  assert.deepEqual([record.final.file, record.final.width, record.final.height], ['final.png', 256, 144]);
  assert.deepEqual(pixelAt(readFile(join(context.root, creative.id, 'final.png')), 10, 10), [32, 64, 96, 255]);
  assert.equal(record.status, 'working');
  end(context, creative);
  await context.status(creative.id, 'done');
  context.api.setTurn(creative.chatId, 'running');
  assert.equal((await context.get(creative.id)).status, 'working');
});

test('a render goes into a layer and the wrong size is refused', async t => {
  const context = setup(t);
  const creative = await started(context);
  const render = () => call(context, creative, 'creative_render', { layer: 'Scene', label: 'Rendered the scene' });
  context.blender.renderSize = [100, 100];
  const bad = await render();
  assert.ok(bad.isError);
  assert.match(bad.text, /100 x 100 but it has to be 256 x 144/);
  assert.equal((await context.get(creative.id)).picture, undefined);
  assert.ok(!readdirSync(join(context.root, creative.id)).some(name => name.endsWith('.png')));
  context.blender.renderSize = undefined;
  const good = await render();
  assert.ok(!good.isError);
  assert.equal(good.content[1].mimeType, 'image/jpeg');
  const layer = await layerOf(context, creative, 'Scene');
  assert.deepEqual([layer.placement.x, layer.placement.y, layer.placement.width, layer.placement.height], [128, 72, 256, 144]);
  assert.equal((await context.get(creative.id)).final, undefined);
});

test('renders wait in one queue, first come first served', async t => {
  const context = setup(t);
  const one = await started(context, 'First one');
  const two = await started(context, 'Second one');
  context.blender.renderGate = gate();
  const first = call(context, one, 'creative_render', { layer: 'Scene', label: 'Rendered' });
  const second = call(context, two, 'creative_render', { layer: 'Scene', label: 'Rendered' });
  await until(() => context.blender.log.length === 1);
  await wait(30);
  assert.equal(context.blender.log.length, 1);
  assert.equal((await context.get(one.id)).now, 'Rendering the 3D scene');
  assert.equal((await context.get(two.id)).now, 'Waiting for another render');
  context.blender.renderGate.open();
  await Promise.all([first, second]);
  const order = context.blender.log.map(line => `${line.split(' ')[1]} ${line.includes(one.id) ? 1 : 2}`);
  assert.deepEqual(order, ['start 1', 'end 1', 'start 2', 'end 2']);
});

test('a dead session restarts from the saved scene and says so', async t => {
  const context = setup(t);
  const creative = await started(context);
  await stage(context, creative);
  const died = await stage(context, creative, 'die');
  assert.ok(died.isError);
  const next = await stage(context, creative);
  assert.match(next.text, /last unsaved change was lost/);
  assert.equal(context.blender.sessions.length, 2);
  assert.match(context.blender.sessions[1].commands[0].blend, /scene\.blend$/);
  context.blender.sessions[1].alive = false;
  await Promise.all([call(context, creative, 'creative_look'), call(context, creative, 'creative_look')]);
  assert.equal(context.blender.sessions.length, 3);
});

test('Blender closes when idle', async t => {
  const context = setup(t, { idleCloseMs: 20 });
  const creative = await started(context);
  await stage(context, creative);
  await wait(50);
  assert.equal(context.blender.sessions[0].alive, true);
  await context.api.request({ type: 'creativePause', id: creative.id });
  await until(() => !context.blender.sessions[0].alive);
  await call(context, creative, 'creative_look');
  assert.equal(context.blender.sessions.length, 2);
});

test('milestones replace by name and can be restored', async t => {
  const context = setup(t);
  const creative = await started(context);
  await stage(context, creative);
  await call(context, creative, 'creative_milestone', { name: 'Posed' });
  const before = (await context.get(creative.id)).milestones[0];
  await stage(context, creative);
  await call(context, creative, 'creative_milestone', { name: 'posed' });
  const record = await context.get(creative.id);
  assert.equal(record.milestones.length, 1);
  assert.equal(record.milestones[0].id, before.id);
  assert.notEqual(record.milestones[0].frame, before.frame);
  await until(() => !existsSync(join(context.root, creative.id, before.frame)), 'the old milestone frame to go');
  assert.match((await call(context, creative, 'creative_restore', { name: 'nope' })).text, /Saved: posed/);
  const restored = await call(context, creative, 'creative_restore', { name: 'POSED' });
  assert.ok(!restored.isError);
  assert.match(restored.text, /Get objects by name from bpy\.data/);
  assert.doesNotMatch((await call(context, creative, 'creative_restore', { name: 'posed' })).text, /bpy\.data/);
  assert.equal((await context.get(creative.id)).steps.at(-1).label, 'Went back to posed');
  assert.match(context.blender.sessions[0].commands.findLast(item => item.op === 'open').blend, /milestones/);
});

test('pictures from files become layers without Blender', async t => {
  const context = setup(t);
  const creative = await started(context);
  assert.match((await call(context, creative, 'creative_milestone', { name: 'Early' })).text, /Add a layer first/);
  const added = await edit(context, creative, [{ do: 'add', name: 'Background', file: picture(t) }], 'Painted the sky');
  assert.ok(!added.isError, added.text);
  assert.equal(added.content[1].mimeType, 'image/jpeg');
  await edit(context, creative, [{ do: 'add', name: 'Knight', file: picture(t, 40, 40), height: 72 }], 'Added the knight');
  const knight = await layerOf(context, creative, 'Knight');
  assert.deepEqual([knight.placement.width, knight.placement.height], [72, 72]);
  assert.match((await edit(context, creative, [{ do: 'remove', layer: 'Dragon' }])).text, /Layers: "Knight", "Background"/);
  assert.match((await edit(context, creative, [{ do: 'add', name: 'x', file: 'draft.png' }])).text, /absolute path/);
  assert.match((await edit(context, creative, [{ do: 'add', name: 'x', file: join(context.root, 'missing.png') }])).text, /no file at/);
  const record = await context.get(creative.id);
  assert.deepEqual(record.steps.map(step => step.label), ['Painted the sky', 'Added the knight']);
  assert.equal(record.scene, undefined);
  assert.equal(context.blender.sessions.length, 0);
});

test('a batch of edits applies all or nothing', async t => {
  const context = setup(t);
  const creative = await started(context);
  await edit(context, creative, [fill('Sky')]);
  const result = await edit(context, creative, [fill('Ground'), { do: 'remove', layer: 'Nope' }]);
  assert.ok(result.isError);
  assert.match(result.text, /Edit 2/);
  assert.deepEqual(await names(context, creative), ['Sky']);
});

test('the Blender guide comes once, with the first scene result', async t => {
  const context = setup(t);
  const creative = await started(context);
  assert.doesNotMatch(context.host.prompts[0].text, /import_asset/);
  assert.match((await call(context, creative, 'creative_look')).text, /import_asset/);
  assert.doesNotMatch((await stage(context, creative)).text, /import_asset/);
});

test('a missing Blender only fails the scene tools', async t => {
  const context = setup(t);
  context.blender.find = async () => { throw new Error('broken'); };
  context.blender.start = async () => { throw new Error('Blender 4.2 or newer was not found.'); };
  const creative = await started(context);
  const result = await stage(context, creative);
  assert.ok(result.isError);
  assert.match(result.text, /was not found/);
  assert.deepEqual((await context.state()).blender, {});
  assert.equal((await context.get(creative.id)).status, 'working');
});

test('old steps and their frames are dropped, milestones keep theirs', async t => {
  const context = setup(t);
  const creative = await started(context);
  for (let i = 0; i < 203; i++) await stage(context, creative);
  const record = await context.get(creative.id);
  assert.equal(record.steps.length, 200);
  await until(() => readdirSync(join(context.root, creative.id, 'frames')).length === 200, 'old frames to go');
});

test('deleting during a stage does not bring the record back', async t => {
  const context = setup(t);
  const creative = await started(context);
  context.blender.runGate = gate();
  const running = stage(context, creative);
  await until(() => context.blender.log.length === 1);
  const deleting = context.api.request({ type: 'creativeDelete', id: creative.id });
  context.blender.runGate.open();
  await deleting;
  assert.ok((await running).isError);
  await wait(40);
  assert.ok(!existsSync(join(context.root, creative.id)));
  assert.equal((await context.state()).creatives.length, 0);
  assert.equal(context.host.pushes.at(-1).type, 'creativeRemoved');
  assert.ok(!context.api.ownsChat(creative.chatId));
  assert.deepEqual(context.host.released, [creative.chatId]);
});

test('a reload pauses running work and keeps broken records on disk', async t => {
  const context = setup(t);
  const creative = await started(context);
  await stage(context, creative);
  await context.api.dispose();
  const broken = join(context.root, '00000000-0000-4000-8000-000000000000');
  mkdirSync(broken);
  writeFileSync(join(broken, 'creative.json'), '{nope');

  const again = setup(t, { root: context.root });
  assert.ok(again.api.ownsChat(creative.chatId));
  const { creatives } = await again.state();
  assert.equal(creatives.length, 1);
  assert.equal(creatives[0].status, 'paused');
  assert.equal(creatives[0].problem, 'Unify was closed while it was working.');
  assert.equal(creatives[0].steps.length, 1);
  assert.ok(existsSync(join(broken, 'creative.json')));

  again.api.chatDeleted(creative.chatId);
  assert.match((await again.get(creative.id)).problem, /chat was deleted/);
  again.host.chats = 5;
  await again.api.request({ type: 'creativeResume', id: creative.id });
  await until(() => again.host.prompts.length === 1);
  assert.equal(again.host.prompts[0].chatId, 'chat-6');
  assert.match(again.host.prompts[0].text, /golem[\s\S]*Continue this creative/);
});

test('only pictures the store writes can be read', async t => {
  const context = setup(t);
  const creative = await started(context);
  writeFileSync(join(context.root, 'secret.jpg'), 'x');
  for (const file of ['../secret.jpg', 'frames/../../secret.jpg', 'frames\\a.jpg', 'creative.json', 'scene.blend', '/etc/passwd']) {
    await assert.rejects(context.api.request({ type: 'creativeImage', id: creative.id, file }), /no such picture/, file);
  }
  const store = new CreativeStore(context.root);
  await assert.rejects(store.remove('..'));
  assert.throws(() => store.folder('../x'));
});

const head = (fields, body = 'Do it') => `---\n${Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join('\n')}\n---\n${body}`;
const mine = { name: 'Mine', description: 'For me', kind: 'thumbnail' };

/** Puts a style where an agent writes it. */
function writeStyle(context, id, files) {
  const place = join(context.root, 'styles', id);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(place, name, '..'), { recursive: true });
    writeFileSync(join(place, name), content);
  }
  return place;
}

test('a creative works without a style, and with one gets its words and its own copy of its files', async t => {
  const context = setup(t);
  assert.deepEqual((await context.state()).processes, []);
  const plain = await started(context);
  assert.equal(plain.processName, '');
  assert.doesNotMatch(context.host.prompts[0].text, /How to work/);
  writeStyle(context, 'mine', {
    'STYLE.md': head({ ...mine, cover: 'images/look.png' }),
    'colours.md': 'Red',
    'images/look.png': pictureFile(solid(64, 36, [200, 40, 40])),
  });
  const [card] = (await context.state()).processes;
  assert.deepEqual([card.id, card.name, card.description, card.kind, card.excerpt, card.usesBlender, typeof card.cover],
    ['mine', 'Mine', 'For me', 'thumbnail', 'Do it', false, 'number']);
  assert.match(await context.api.request({ type: 'creativeProcessCover', id: 'mine' }), /^data:image\//);

  context.host.folder = folder(t);
  await context.api.request({ type: 'creativeStart', draft: { ...draft, processId: 'mine' } });
  await until(() => context.host.prompts.length === 2);
  const prompt = context.host.prompts[1].text;
  assert.match(prompt, /How to work \(Mine\)[^\n]*:\nDo it/);
  assert.match(prompt, /colours\.md/);
  assert.ok(prompt.includes(join(context.host.folder, 'style', 'images', 'look.png')));
  assert.ok(prompt.includes(join(context.host.folder, 'style')));
  assert.equal(readFileSync(join(context.host.folder, 'style', 'colours.md'), 'utf8'), 'Red');

  await assert.rejects(context.api.request({ type: 'creativeRemoveProcess', id: '../mine' }), /no such style/);
  await context.api.request({ type: 'creativeRemoveProcess', id: 'mine' });
  assert.equal((await context.state()).processes.length, 0);
  assert.deepEqual(readdirSync(join(context.root, 'styles')), []);
  assert.ok(existsSync(join(context.host.folder, 'style', 'STYLE.md')));
  await assert.rejects(context.api.request({ type: 'creativeProcessCover', id: 'mine' }), /no such style/);
});

test('a style with something wrong is shown with what to put right and cannot be used', async t => {
  const cases = [
    [{ 'notes.md': 'x' }, /no STYLE\.md/],
    [{ 'STYLE.md': 'Do it' }, /must start with/],
    [{ 'STYLE.md': head({ kind: 'video' }) }, /needs a name/],
    [{ 'STYLE.md': head({ name: 'A', kind: 'poster' }) }, /kind: thumbnail/],
    [{ 'STYLE.md': head(mine, '') }, /how to work/],
    [{ 'STYLE.md': head({ ...mine, cover: '../look.png' }) }, /not a file in the folder/],
    [{ 'STYLE.md': head({ ...mine, cover: 'notes.md' }), 'notes.md': 'x' }, /must be a PNG/],
  ];
  const context = setup(t);
  cases.forEach(([files], index) => writeStyle(context, `style-${index}`, files));
  writeStyle(context, 'good', { 'STYLE.md': head({ ...mine, name: 'Good' }) });
  const { processes, brokenProcesses } = await context.state();
  assert.deepEqual(processes.map(item => item.id), ['good']);
  assert.equal(brokenProcesses.length, cases.length);
  cases.forEach(([, problem], index) => assert.match(brokenProcesses.find(item => item.id === `style-${index}`).problem, problem));
  const { name, kind } = brokenProcesses.find(item => item.id === 'style-5');
  assert.deepEqual([name, kind], ['Mine', 'thumbnail']);
  assert.deepEqual(brokenProcesses.find(item => item.id === 'style-0').name, 'style-0');
  await assert.rejects(context.api.request({ type: 'creativeStart', draft: { ...draft, processId: 'style-5' } }), /"Mine" cannot be used.*not a file/);
  await context.api.request({ type: 'creativeRemoveProcess', id: 'style-5' });
  assert.ok(!existsSync(join(context.root, 'styles', 'style-5')));
});

test('styles are read again after they were written, and hidden files stay behind', async t => {
  const context = setup(t);
  const sent = () => context.host.pushes.filter(message => message.type === 'creativeProcesses');
  writeStyle(context, 'mine', { 'STYLE.md': head(mine), '.env': 'secret', 'more.md': 'x' });
  await context.api.refreshStyles();
  assert.equal(sent().length, 0, 'nothing is read before the screen was opened');
  assert.equal((await context.state()).processes[0].excerpt, 'Do it');
  await context.api.refreshStyles();
  assert.equal(sent().length, 0, 'nothing is sent when nothing changed');

  writeStyle(context, 'mine', { 'STYLE.md': head(mine, 'Do it in Blender') });
  await context.api.refreshStyles();
  assert.deepEqual([sent()[0].processes[0].excerpt, sent()[0].processes[0].usesBlender], ['Do it in Blender', true]);
  writeStyle(context, 'mine', { 'STYLE.md': 'Oops' });
  await context.api.request({ type: 'creativeRefreshProcesses' });
  assert.deepEqual([sent()[1].processes.length, sent()[1].brokenProcesses.length], [0, 1]);

  writeStyle(context, 'mine', { 'STYLE.md': head(mine) });
  context.host.folder = folder(t);
  await context.api.request({ type: 'creativeStart', draft: { ...draft, processId: 'mine' } });
  await until(() => context.host.prompts.length === 1);
  assert.deepEqual(readdirSync(join(context.host.folder, 'style')).sort(), ['STYLE.md', 'more.md']);
});

/** A creative at work in a style, and a way to suggest and answer changes to it. */
async function styled(t, files = { 'STYLE.md': head(mine, 'Use red.\nKeep it calm.'), 'notes.md': 'One\r\nTwo\r\nThree\r\n' }) {
  const context = setup(t);
  const place = writeStyle(context, 'mine', files);
  context.host.folder = folder(t);
  const { id } = await context.api.request({ type: 'creativeStart', draft: { ...draft, processId: 'mine' } });
  await until(() => context.host.prompts.length === 1);
  const creative = await context.get(id);
  context.api.setTurn(creative.chatId, 'running');
  return {
    ...context,
    creative,
    suggest: (changes, title = 'Bolder') => call(context, creative, 'creative_suggest_style', { title, description: 'You asked for it.', changes }),
    changes: async () => (await context.get(id)).styleChanges ?? [],
    answer: (changeId, accept) => context.api.request({ type: 'creativeStyleChange', id, changeId, accept }),
    read: name => readFileSync(join(place, name), 'utf8'),
    write: (name, content) => writeFileSync(join(place, name), content),
    has: name => existsSync(join(place, name)),
  };
}

test('a suggested style change is only written when the user accepts it', async t => {
  const style = await styled(t);
  await style.suggest([
    { path: join(style.host.folder, 'style', 'STYLE.md'), find: 'red', replace: 'blue' },
    { path: 'notes.md', find: 'Two', replace: 'Two and a half' },
    { path: 'extra/light.md', content: 'Warm light.' },
  ]);
  const [change] = await style.changes();
  assert.deepEqual([change.title, change.status, change.styleName], ['Bolder', 'open', 'Mine']);
  assert.deepEqual(change.files, [
    { path: 'STYLE.md', edits: [{ before: 'Use red.', after: 'Use blue.' }] },
    { path: 'notes.md', edits: [{ before: 'Two', after: 'Two and a half' }] },
    { path: 'extra/light.md', added: true, edits: [{ before: '', after: 'Warm light.' }] },
  ]);
  assert.match(style.read('STYLE.md'), /Use red/);
  assert.ok(!style.has('extra'));

  await style.answer(change.id, true);
  assert.match(style.read('STYLE.md'), /Use blue\.\nKeep it calm/);
  assert.equal(style.read('notes.md'), 'One\r\nTwo and a half\r\nThree\r\n', 'line ends stay as they were');
  assert.equal(style.read('extra/light.md'), 'Warm light.');
  assert.equal((await style.changes())[0].status, 'accepted');
  await assert.rejects(style.answer(change.id, true), /already answered/);
});

test('a declined style change leaves the style alone and the agent hears of it', async t => {
  const style = await styled(t);
  const before = style.read('STYLE.md');
  await style.suggest([{ path: 'STYLE.md', find: 'red', replace: 'blue' }]);
  const [change] = await style.changes();
  await style.answer(change.id, false);
  assert.equal(style.read('STYLE.md'), before);
  assert.equal((await style.changes())[0].status, 'declined');
  const result = await edit(style, style.creative, [fill('Sky')]);
  assert.match(JSON.stringify(result), /declined your suggestion/);
});

test('style changes that do not fit any more are refused whole', async t => {
  const style = await styled(t);
  await style.suggest([{ path: 'notes.md', find: 'One', replace: '1' }, { path: 'STYLE.md', find: 'red', replace: 'blue' }], 'First');
  await style.suggest([{ path: 'notes.md', find: 'Three', replace: '3' }], 'Second');
  const [first, second] = await style.changes();
  style.write('STYLE.md', head(mine, 'Use green.'));
  await assert.rejects(style.answer(first.id, true), /no longer fits/);
  assert.match(style.read('notes.md'), /One/);
  assert.equal((await style.changes())[0].status, 'open');
  await style.answer(second.id, true);
  assert.match(style.read('notes.md'), /One\r\nTwo\r\n3/);
  style.write('STYLE.md', head(mine, 'Use red.'));
  await style.answer(first.id, true);
  assert.match(style.read('notes.md'), /1\r\nTwo\r\n3/);
});

test('a style change that breaks the style is put back', async t => {
  const style = await styled(t);
  const long = `${'x'.repeat(200)}\n`.repeat(Math.ceil(Number(/const MAX_INSTRUCTIONS = ([\d_]+)/.exec(readFileSync(new URL('../src/engine/creatives/styles.ts', import.meta.url), 'utf8'))[1].replaceAll('_', '')) / 201) - 2);
  await style.suggest([{ path: 'extra.md', content: 'New' }, { path: 'STYLE.md', find: 'Use red.', replace: 'Use red. '.repeat(40) }]);
  const [change] = await style.changes();
  const broken = head(mine, `Use red.\n${long}`);
  style.write('STYLE.md', broken);
  await assert.rejects(style.answer(change.id, true), /too long/);
  assert.equal(style.read('STYLE.md'), broken);
  assert.ok(!style.has('extra.md'));
});

test('only sound style changes can be suggested, and a few at a time', async t => {
  const style = await styled(t, { 'STYLE.md': head(mine, 'red and red'), 'look.png': pictureFile(solid(8, 8)) });
  for (const [changes, problem] of [
    [[{ path: '../other.md', content: 'x' }], /not a file of the style/],
    [[{ path: '.env.md', content: 'x' }], /not a file of the style/],
    [[{ path: 'look.png', find: 'a', replace: 'b' }], /cannot be changed this way/],
    [[{ path: 'run.py', content: 'x' }], /cannot be changed this way/],
    [[{ path: 'missing.md', find: 'a', replace: 'b' }], /no file/],
    [[{ path: 'STYLE.md', content: 'x' }], /already is a file/],
    [[{ path: 'STYLE.md', find: 'red', replace: 'b' }], /more than once/],
    [[{ path: 'STYLE.md', find: 'pink', replace: 'b' }], /word for word/],
    [[{ path: 'STYLE.md', find: 'name: Mine', replace: 'nom: Mine' }], /needs a name/],
  ]) assert.match(JSON.stringify(await style.suggest(changes).catch(error => error.message)), problem);
  assert.equal((await style.changes()).length, 0);
  for (let i = 0; i < 5; i++) await style.suggest([{ path: `n${i}.md`, content: 'x' }]);
  assert.match(JSON.stringify(await style.suggest([{ path: 'n9.md', content: 'x' }]).catch(error => error.message)), /several suggestions/);

  const plain = await started(style);
  assert.match(JSON.stringify(await call(style, plain, 'creative_suggest_style', { title: 'a', description: 'b', changes: [{ path: 'a.md', content: 'x' }] }).catch(error => error.message)), /has no style/);
});

test('the skill for making styles names exactly the effects, transitions and limits there are', () => {
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const skill = read('media/skills/creative-styles/SKILL.md');
  const listed = start => [...new RegExp(`${start}([^.]*)\\.`).exec(skill)[1].matchAll(/`([^`]+)`/g)].map(match => match[1]);
  assert.deepEqual(listed('- Effects on a layer or on everything:'), [...EFFECT_TYPES]);
  assert.deepEqual(listed('- Transitions:'), [...PASSAGE_TYPES]);
  const source = read('src/engine/creatives/styles.ts');
  const limit = name => Number(new RegExp(`const ${name} = ([\\d_]+);`).exec(source)[1].replaceAll('_', ''));
  assert.ok(skill.includes(`At most ${limit('MAX_FILES')} files, ${limit('MAX_BYTES') / 1_000_000} MB and ${limit('MAX_DEPTH')} levels`));
  assert.ok(skill.includes(`at most ${limit('MAX_STYLE_NAME')} characters`));
  assert.ok(skill.includes(`at most ${limit('MAX_DESCRIPTION')} characters`));
  assert.ok(skill.includes(`${limit('MAX_INSTRUCTIONS').toLocaleString('en-US')} characters`));
});

test('export composes a PNG from the layers and never overwrites', async t => {
  const context = setup(t);
  const creative = await started(context);
  await assert.rejects(context.api.request({ type: 'creativeExport', id: creative.id }), /no picture to export/);
  await edit(context, creative, [fill('Sky', '#204060')]);
  await context.api.request({ type: 'creativeRename', id: creative.id, name: 'Boss: fight?' });
  assert.deepEqual(context.host.renamed, [[creative.chatId, 'Boss: fight?']]);
  assert.equal(await context.api.request({ type: 'creativeExport', id: creative.id }), undefined);
  const target = folder(t);
  context.host.picked = target;
  await context.api.request({ type: 'creativeExport', id: creative.id });
  await userEdit(context, creative, { do: 'content', layer: (await layerOf(context, creative, 'Sky')).id, content: { type: 'fill', color: '#ff0000', angle: 0 } });
  await context.api.request({ type: 'creativeExport', id: creative.id });
  assert.deepEqual(readdirSync(target).sort(), ['Boss fight 2.png', 'Boss fight.png']);
  assert.deepEqual(pixelAt(readFile(join(target, 'Boss fight 2.png')), 5, 5), [255, 0, 0, 255]);
  assert.deepEqual(pixelAt(readFile(join(target, 'Boss fight.png')), 5, 5), [32, 64, 96, 255]);
});

test('a user edit does not wait for a render and survives it', async t => {
  const context = setup(t);
  const creative = await started(context);
  await edit(context, creative, [fill('Title')]);
  context.blender.renderGate = gate();
  const render = call(context, creative, 'creative_render', { layer: 'Scene', label: 'Rendered' });
  await until(() => context.blender.log.length === 1);
  const title = await layerOf(context, creative, 'Title');
  await userEdit(context, creative, { do: 'set', layer: title.id, values: { opacity: 0.5 } });
  assert.equal((await layerOf(context, creative, 'Title')).opacity, 0.5);
  context.blender.renderGate.open();
  assert.ok(!(await render).isError);
  assert.equal((await layerOf(context, creative, 'Title')).opacity, 0.5);
  assert.deepEqual(await names(context, creative), ['Title', 'Scene']);
});

test('a subject render keeps what the user set on that layer', async t => {
  const context = setup(t);
  const creative = await started(context);
  const args = { layer: 'Hero', label: 'Rendered the hero', subjects: ['Hero'] };
  assert.ok(!(await call(context, creative, 'creative_render', args)).isError);
  assert.deepEqual(context.blender.sessions[0].commands.find(item => item.op === 'render').subjects, ['Hero']);
  const hero = await layerOf(context, creative, 'Hero');
  await userEdit(context, creative, { do: 'set', layer: hero.id, values: { placement: { x: 200 } } });
  await userEdit(context, creative, {
    do: 'effect', layer: hero.id, effect: { id: 'sat', type: 'color', on: true, values: { saturation: 1.3 } },
  });
  assert.ok(!(await call(context, creative, 'creative_render', args)).isError);
  const after = await layerOf(context, creative, 'Hero');
  assert.notEqual(after.content.file, hero.content.file);
  assert.equal(after.placement.x, 200);
  assert.equal(after.effects[0].values.saturation, 1.3);
});

test('a cutout hugs its subject and stays put when the subject changes shape', async t => {
  const context = setup(t);
  const creative = await started(context);
  const args = { layer: 'Hero', label: 'Rendered the hero', subjects: ['Hero'] };
  const hugs = ({ crop }, box) => {
    near(crop.left * 256, box.left - 4, 'left');
    near(crop.top * 144, box.top - 4, 'top');
    near((1 - crop.right) * 256, box.right + 4, 'right');
    near((1 - crop.bottom) * 144, box.bottom + 4, 'bottom');
  };
  const small = { left: 80, top: 40, right: 180, bottom: 120 };
  context.blender.renderPixels = cutout(small);
  assert.ok(!(await call(context, creative, 'creative_render', args)).isError);
  const hero = await layerOf(context, creative, 'Hero');
  hugs(hero, small);
  const [x, y] = placed(hero, 128, 72);
  near(x, 128, 'x');
  near(y, 72, 'y');

  const placement = { x: 60, y: 90, rotation: 30, flip: true };
  await userEdit(context, creative, { do: 'set', layer: hero.id, values: { placement } });
  const moved = await layerOf(context, creative, 'Hero');
  const big = { left: 30, top: 20, right: 200, bottom: 130 };
  context.blender.renderPixels = cutout(big);
  assert.ok(!(await call(context, creative, 'creative_render', args)).isError);
  const after = await layerOf(context, creative, 'Hero');
  hugs(after, big);
  for (const [px, py] of [[128, 72], [40, 100]]) {
    const before = placed(moved, px, py);
    const now = placed(after, px, py);
    near(now[0], before[0], 'x');
    near(now[1], before[1], 'y');
  }
});

test('an outline on words is dark unless a colour is given', async t => {
  const context = setup(t);
  const creative = await started(context);
  await edit(context, creative, [
    { do: 'add', name: 'Title', text: { text: 'BOSS' }, effects: [{ type: 'outline' }] },
    fill('Card', '#204060', { effects: [{ type: 'outline' }] }),
  ]);
  assert.equal((await layerOf(context, creative, 'Title')).effects[0].color, '#101014');
  assert.equal((await layerOf(context, creative, 'Card')).effects[0].color, '#ffffff');
});

test('undo and redo cover the user and the agent, in order', async t => {
  const context = setup(t);
  const creative = await started(context);
  await edit(context, creative, [fill('First')]);
  const first = await layerOf(context, creative, 'First');
  await userEdit(context, creative, { do: 'set', layer: first.id, values: { opacity: 0.5 } });
  await edit(context, creative, [fill('Second')]);
  const step = type => context.api.request({ type, id: creative.id });
  await step('creativeUndo');
  assert.deepEqual(await names(context, creative), ['First']);
  await step('creativeUndo');
  assert.equal((await layerOf(context, creative, 'First')).opacity, 1);
  assert.equal((await context.get(creative.id)).canRedo, true);
  await step('creativeRedo');
  assert.equal((await layerOf(context, creative, 'First')).opacity, 0.5);
  await userEdit(context, creative, { do: 'set', layer: first.id, values: { hidden: true } });
  assert.equal((await context.get(creative.id)).canRedo, false);
  assert.equal((await context.get(creative.id)).canUndo, true);
});

test('the agent hears about the user changes once', async t => {
  const context = setup(t);
  const creative = await started(context);
  await edit(context, creative, [fill('Golem', '#204060', { effects: [{ type: 'color' }] })]);
  const golem = await layerOf(context, creative, 'Golem');
  await userEdit(context, creative, { do: 'set', layer: golem.id, values: { placement: { x: 10 } } });
  await userEdit(context, creative, {
    do: 'effect', layer: golem.id, effect: { ...golem.effects[0], values: { ...golem.effects[0].values, saturation: 1.3 } },
  });
  const first = await call(context, creative, 'creative_picture');
  assert.match(first.text, /The user moved "Golem" and raised Saturation of Colour on "Golem" to 1\.3\. Keep these\./);
  assert.match(first.text, /Set by the user/);
  assert.doesNotMatch((await call(context, creative, 'creative_picture')).text, /Keep these/);
  const refused = await edit(context, creative, [{ do: 'change', layer: 'Golem', x: 200 }]);
  assert.match(refused.text, /by hand/);
  assert.equal((await layerOf(context, creative, 'Golem')).placement.x, 10);
  await note(context, creative, 'Put the golem on the right');
  await call(context, creative, 'creative_picture');
  assert.ok(!(await edit(context, creative, [{ do: 'change', layer: 'Golem', x: 200 }], 'Moved', { replace_user_edits: true })).isError);
});

test('each agent edit is announced before the record that holds it', async t => {
  const context = setup(t);
  await context.state();
  const creative = await started(context);
  context.host.pushes.length = 0;
  await edit(context, creative, [fill('Sky')], 'Filled the sky');
  const index = context.host.pushes.findIndex(message => message.type === 'creativeEdited');
  assert.ok(index >= 0);
  const edited = context.host.pushes[index];
  assert.equal(edited.label, 'Filled the sky');
  assert.deepEqual(edited.changes.map(change => change.do), ['add']);
  const after = context.host.pushes[index + 1];
  assert.equal(after.type, 'creativeChanged');
  assert.deepEqual(after.creative.picture.layers.map(layer => layer.name), ['Sky']);
});

test('the scene moving is sent before the step, and its folder removed', async t => {
  const context = setup(t);
  await context.state();
  const creative = await started(context);
  context.host.pushes.length = 0;
  await stage(context, creative);
  const index = context.host.pushes.findIndex(message => message.type === 'creativeSceneMotion');
  assert.deepEqual(context.host.pushes[index].changed, ['Hero']);
  assert.equal(context.host.pushes[index].frames.length, 2);
  assert.equal(context.host.pushes[index + 1].type, 'creativeChanged');
  assert.ok(!readdirSync(join(context.root, creative.id)).some(name => name.startsWith('motion-')));
  const record = await context.get(creative.id);
  assert.deepEqual(record.sceneShot.changed, ['Hero']);
  assert.equal(record.frame, record.sceneShot.frame);
  await edit(context, creative, [fill('Sky')]);
  const layered = await context.get(creative.id);
  await stage(context, creative);
  const later = await context.get(creative.id);
  assert.equal(later.frame, layered.frame);
  assert.notEqual(later.sceneShot.frame, layered.sceneShot.frame);
  assert.equal(later.steps.at(-1).scene, true);
});

test('milestones put the layers back and keep what the user did since', async t => {
  const context = setup(t);
  const creative = await started(context);
  await edit(context, creative, [fill('Sky', '#204060')]);
  await call(context, creative, 'creative_milestone', { name: 'Calm' });
  await edit(context, creative, [{ do: 'change', layer: 'Sky', fill: { color: '#ff0000' } }, fill('Fog')]);
  const sky = await layerOf(context, creative, 'Sky');
  await userEdit(context, creative, { do: 'set', layer: sky.id, values: { opacity: 0.5 } });
  const restored = await call(context, creative, 'creative_restore', { name: 'calm' });
  assert.ok(!restored.isError, restored.text);
  assert.deepEqual(await names(context, creative), ['Sky']);
  const back = await layerOf(context, creative, 'Sky');
  assert.equal(back.content.color, '#204060');
  assert.equal(back.opacity, 0.5);
  await context.api.request({ type: 'creativeUndo', id: creative.id });
  assert.deepEqual(await names(context, creative), ['Sky', 'Fog']);
});

test('a creative from before layers gets its picture as one layer', async t => {
  const context = setup(t);
  const creative = await started(context);
  await context.api.dispose();
  const path = join(context.root, creative.id);
  const record = JSON.parse(readFileSync(join(path, 'creative.json'), 'utf8'));
  delete record.picture;
  record.final = { file: 'final.png', at: 1, width: 256, height: 144 };
  writeFileSync(join(path, 'creative.json'), JSON.stringify(record));
  writeFileSync(join(path, 'final.png'), pictureFile(solid(256, 144)));
  const again = setup(t, { root: context.root });
  const loaded = await again.get(creative.id);
  assert.deepEqual(loaded.picture.layers.map(layer => [layer.name, layer.content.type, layer.placement.width]), [['Picture', 'image', 256]]);
});

test('the user adds text and pictures that count as theirs', async t => {
  const context = setup(t);
  const creative = await started(context);
  const id = await context.api.request({ type: 'creativeText', id: creative.id, text: { text: 'BOSS FIGHT' } });
  let record = await context.get(creative.id);
  const words = record.picture.layers.find(layer => layer.id === id);
  assert.equal(words.content.font, 'Arial');
  assert.equal(words.content.size, Math.round(144 * 0.12));
  assert.ok(words.yours.content);
  await context.api.request({ type: 'creativeText', id: creative.id, layer: id, text: { size: 40 } });
  assert.equal(context.host.drawn.at(-1).size, 40);
  assert.equal(context.host.drawn.at(-1).text, 'BOSS FIGHT');
  assert.equal(await context.api.request({ type: 'creativeAddImage', id: creative.id }), undefined);
  context.host.picked = picture(t, 512, 512);
  const added = await context.api.request({ type: 'creativeAddImage', id: creative.id });
  record = await context.get(creative.id);
  const image = record.picture.layers.find(layer => layer.id === added);
  assert.deepEqual([image.placement.width, image.placement.height], [144, 144]);
  assert.ok((await edit(context, creative, [{ do: 'remove', layer: image.name }])).isError);
  await until(async () => {
    const { frame } = await context.get(creative.id);
    return frame !== undefined && existsSync(join(context.root, creative.id, frame));
  }, 'the redraw');
  await frameOf(context, creative);
});

test('a note on layers names what is under the marked area', async t => {
  const context = setup(t);
  const creative = await started(context);
  await edit(context, creative, [fill('Sky'), { do: 'add', name: 'Knight', file: picture(t, 40, 40), width: 60, x: 60, y: 70 }]);
  await note(context, creative, 'Bigger', { x: 0.2, y: 0.4, width: 0.1, height: 0.1 });
  assert.match((await call(context, creative, 'creative_picture')).text, /it covers Knight\)/);
});

test('assets are found, ranked and never taken from outside', async t => {
  const outer = folder(t);
  const project = join(outer, 'game');
  const put = path => {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), 'x');
  };
  ['models/golem.fbx', 'models/old golem.obj', 'golem/floor.png', 'anims/golemWalk.fbx', 'node_modules/golem.png', '.cache/golem.png',
    '.unify/chats/golem.png', '.unify/art/golem.wav', 'notes.txt'].forEach(put);
  writeFileSync(join(outer, 'secret.png'), 'x');
  mkdirSync(join(outer, 'elsewhere'));
  writeFileSync(join(outer, 'elsewhere', 'stolen.png'), 'x');
  symlinkSync(join(outer, 'elsewhere'), join(project, 'link'), 'junction');

  const found = await findAssets(project, 'golem');
  assert.deepEqual(found.map(asset => [asset.path, asset.kind]), [
    ['models/golem.fbx', 'model'], ['anims/golemWalk.fbx', 'animation'], ['.unify/art/golem.wav', 'audio'],
    ['models/old golem.obj', 'model'], ['golem/floor.png', 'image'],
  ]);
  assert.equal((await findAssets(project, 'stolen')).length, 0);
  assert.equal((await findAssets(project, '', 2)).length, 2);

  const mentions = await resolveMentions(
    'Use @models/golem.fbx, and @"models/old golem.obj" with @floor. Not @../secret.png @link/stolen.png me@golem/floor.png', project);
  assert.deepEqual(mentions.map(item => item.mention), ['models/golem.fbx', 'models/old golem.obj', 'floor']);
  assert.ok(mentions.every(item => item.path.startsWith(project)));
});

test('tool arguments are checked strictly', () => {
  assert.equal(CREATIVE_TOOLS.length, 10);
  assert.ok(CREATIVE_TOOLS.every(item => isCreativeTool(item.name)));
  assert.ok(!isCreativeTool('toString'));
  assert.ok(parseCreativeCall('creative_render', { layer: 'a', label: 'b', samples: 64, subjects: ['Hero'] }).ok);
  assert.ok(parseCreativeCall('creative_edit', { label: 'a', edits: [{ do: 'effect', type: 'glow', size: 20, color: '#ff0000' }] }).ok);
  const bad = edits => ['creative_edit', { label: 'a', edits }];
  for (const [name, args] of [
    ['creative_stage', { label: 'x'.repeat(141), code: 'a' }], ['creative_stage', { label: 'a', code: 'x'.repeat(100_001) }],
    ['creative_milestone', { name: 'x'.repeat(41) }], ['creative_look', { view: 'under' }], ['creative_look', { smol: true }],
    ['creative_render', { layer: 'a', label: 'b', grade: {} }], ['creative_render', { layer: 'a', label: 'b', samples: 1.5 }],
    ['creative_render', { label: 'b' }], ['creative_finish', {}], ['creative_show', { label: 'a' }], ['toString', {}],
    bad([]), bad([{ do: 'add', name: 'x' }]), bad([{ do: 'add', name: 'x', file: 'a', text: { text: 'b' } }]),
    bad([{ do: 'effect', type: 'glow', size: 999 }]), bad([{ do: 'change', layer: 'x', colour: '#000000' }]),
  ]) assert.equal(parseCreativeCall(name, args).ok, false, JSON.stringify([name, args]));
});

/** A chat whose agent started creatives; `tell` decides whether it counts as told. */
function agentChat(t, extra = {}) {
  const reports = [];
  const removed = [];
  const context = setup(t, extra);
  Object.assign(context.host, {
    agentWorkChanged: ({ creative, folder: files }) => {
      reports.push({ status: creative.status, awaiting: Boolean(creative.startedBy.awaiting), files });
      return Boolean(creative.startedBy.awaiting) && creative.status === 'done';
    },
    agentWorkRemoved: ({ creative }) => removed.push(creative.id),
  });
  return { ...context, reports, removed, agent: context.api.forAgent('main-chat') };
}

async function finished(context, id) {
  await until(() => context.host.prompts.length > 0, 'the first prompt');
  const creative = await context.get(id);
  context.api.setTurn(creative.chatId, 'running');
  await edit(context, creative, [fill('Sky')]);
  await call(context, creative, 'creative_finish', { summary: 'done' });
  end(context, creative);
  await context.status(id, 'done');
  return creative;
}

test('what an agent started is reported to its chat, and its end only once', async t => {
  const context = agentChat(t);
  // The Creatives screen was never opened.
  const { creative, folder: files } = await context.agent.start(draft);
  assert.deepEqual(creative.startedBy, { chatId: 'main-chat', awaiting: true });
  assert.equal(files, join(context.root, creative.id));
  await until(() => context.reports.some(report => report.status === 'working'));
  await finished(context, creative.id);
  assert.equal(context.reports.filter(report => report.status === 'done' && report.awaiting).length, 1);
  assert.deepEqual((await context.get(creative.id)).startedBy, { chatId: 'main-chat' });
  await context.api.request({ type: 'creativeUndo', id: creative.id });
  assert.equal(context.reports.filter(report => report.status === 'done' && report.awaiting).length, 1);

  const before = context.reports.length;
  await context.agent.note(creative.id, 'Make it darker');
  const after = context.reports.slice(before);
  assert.ok(!after.some(report => report.status === 'done' && report.awaiting), 'the old end is no news');
  assert.equal((await context.get(creative.id)).startedBy.awaiting, true);
  assert.equal((await context.get(creative.id)).status, 'working');
});

test('an agent reaches only the creatives it started', async t => {
  const context = agentChat(t);
  const theirs = await started(context);
  assert.deepEqual(context.reports, []);
  assert.deepEqual(context.agent.list(), []);
  await assert.rejects(context.agent.note(theirs.id, 'Hello'), /started no creative/);
  assert.throws(() => context.agent.pause(theirs.id), /started no creative/);
  const { creative } = await context.agent.start(draft);
  assert.deepEqual(context.agent.list().map(work => work.creative.id), [creative.id]);
  assert.deepEqual(context.api.forAgent('another-chat').list(), []);
  assert.throws(() => context.api.forAgent('another-chat').pause(creative.id), /started no creative/);
  await context.status(creative.id, 'working');
  context.agent.pause(creative.id);
  const paused = await context.get(creative.id);
  assert.deepEqual([paused.status, paused.startedBy], ['paused', { chatId: 'main-chat' }]);
  await context.api.request({ type: 'creativeDelete', id: creative.id });
  assert.deepEqual(context.removed, [creative.id]);
});

test('a start of Unify reports nothing of earlier creatives', async t => {
  const first = agentChat(t);
  const { creative } = await first.agent.start(draft);
  await first.status(creative.id, 'working');
  await wait(50);
  first.api.dispose();
  const second = agentChat(t, { root: first.root });
  assert.equal((await second.get(creative.id)).status, 'paused');
  assert.deepEqual(second.reports, []);
  assert.deepEqual(second.agent.list().map(work => work.creative.id), [creative.id]);
});
