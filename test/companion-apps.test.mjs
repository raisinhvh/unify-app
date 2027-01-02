import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import WebSocket from 'ws';

const require = createRequire(import.meta.url);
const tunnel = {
  name: 'mock-companion-tunnel',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^\.\/tunnel$/ }, () => ({ path: 'tunnel', namespace: 'mock-tunnel' }));
    pluginBuild.onLoad({ filter: /.*/, namespace: 'mock-tunnel' }, () => ({
      contents: `export class QuickTunnel {
        constructor(directory, onUrl) { this.onUrl = onUrl; }
        async start(port) { globalThis.companionAppsPort = port; this.onUrl('https://test.trycloudflare.com'); }
        stop() {}
      }`,
      loader: 'js',
    }));
  },
};
async function load(entry, plugins = []) {
  const result = await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false, plugins });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, module, module.exports);
  return module.exports;
}
const { CompanionBridge } = await load('src/main/companion/index.ts', [tunnel]);
const { allowedRequest } = await load('src/main/companion/appChannels.ts');

const creativeId = '11111111-1111-4111-8111-111111111111';
const fileId = '22222222-2222-4222-8222-222222222222';
const root = mkdtempSync(join(tmpdir(), 'unify-companion-apps-'));
const homeBefore = process.env.UNIFY_HOME;
process.env.UNIFY_HOME = join(root, 'home');
const posted = [];
let engineReady = true;
const bridge = new CompanionBridge(root, join(root, 'media'), '1.0.0', message => {
  if (!engineReady) return false;
  posted.push(message);
  return true;
});
await bridge.setEnabled(true);
const port = globalThis.companionAppsPort;
const stored = () => JSON.parse(readFileSync(join(root, 'companion.json'), 'utf8'));
const { token } = stored();
const sockets = [];

after(() => {
  for (const socket of sockets) socket.terminate();
  bridge.stop();
  if (homeBefore === undefined) delete process.env.UNIFY_HOME;
  else process.env.UNIFY_HOME = homeBefore;
  rmSync(root, { recursive: true, force: true });
});

async function until(check) {
  for (let tries = 0; tries < 200; tries++) {
    const found = check();
    if (found) return found;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('It never happened.');
}

async function phone(device) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  sockets.push(socket);
  const got = [];
  socket.on('message', raw => got.push(JSON.parse(raw.toString())));
  await new Promise(resolve => socket.once('open', resolve));
  const send = envelope => socket.send(JSON.stringify(envelope));
  send({ type: 'hello', token, device, protocol: 1 });
  const welcome = await until(() => got.find(envelope => envelope.type === 'welcome'));
  return {
    welcome,
    send,
    post: message => send({ type: 'post', message }),
    hosts: () => got.filter(envelope => envelope.type === 'host').map(envelope => envelope.message),
    /** Everything sent before this has been handled. */
    async settled() {
      const before = got.filter(envelope => envelope.type === 'pong').length;
      send({ type: 'ping' });
      await until(() => got.filter(envelope => envelope.type === 'pong').length > before);
    },
  };
}
const first = await phone('First');
const second = await phone('Second');

test('welcome names the apps', () => {
  assert.deepEqual(first.welcome.apps, ['creatives', 'scheduler']);
});

test('an answer goes only to the phone that asked, with its own request id', async () => {
  first.post({ type: 'creativesOpen', requestId: 'creatives:1:0' });
  second.post({ type: 'creativesOpen', requestId: 'creatives:1:0' });
  await until(() => posted.length === 2);
  assert.notEqual(posted[0].requestId, posted[1].requestId);
  bridge.forward({ type: 'creativeReply', requestId: posted[0].requestId, ok: true, data: { creatives: [] } });
  bridge.forward({ type: 'creativeReply', requestId: 'creatives:1:0', ok: true });
  await first.settled();
  await second.settled();
  assert.deepEqual(first.hosts(), [{ type: 'creativeReply', requestId: 'creatives:1:0', ok: true, data: { creatives: [] } }]);
  assert.deepEqual(second.hosts(), []);
});

test('an app speaks only to phones that show it', async () => {
  first.send({ type: 'watchApp', app: 'creatives' });
  second.send({ type: 'watchApp', app: 'unheard-of' });
  await first.settled();
  await second.settled();
  bridge.forward({ type: 'creativeRemoved', id: 'x' });
  bridge.forward({ type: 'creativeEdited', id: 'x' });
  await first.settled();
  await second.settled();
  assert.deepEqual(first.hosts().slice(1), [{ type: 'creativeRemoved', id: 'x' }]);
  assert.deepEqual(second.hosts(), []);
  first.send({ type: 'watchApp', app: null });
  await first.settled();
  bridge.forward({ type: 'creativeRemoved', id: 'y' });
  await first.settled();
  assert.equal(first.hosts().length, 2);
});

test('what needs somebody at the PC, and what is malformed, is refused', async () => {
  const before = posted.length;
  const refused = [
    { type: 'creativeExport', requestId: 'r', id: 'x' },
    { type: 'creativeChooseBlender', requestId: 'r' },
    { type: 'creativeAddImage', requestId: 'r', id: 'x' },
    { type: 'creativeEdit', requestId: 'r', id: 'x' },
    { type: 'creativesOpen' },
    { type: 'creativeNote', requestId: 'r', id: 'x' },
    { type: 'creativeRename', requestId: 'r', id: 'x', name: ' ' },
    { type: 'toString', requestId: 'r' },
  ];
  for (const message of refused) {
    assert.equal(allowedRequest(message), undefined, message.type);
    first.post(message);
  }
  await first.settled();
  assert.equal(posted.length, before);
});

test('a phone hears at once that the engine is not ready', async () => {
  engineReady = false;
  first.post({ type: 'creativesOpen', requestId: 'early' });
  const answer = await until(() => first.hosts().find(message => message.requestId === 'early'));
  engineReady = true;
  assert.equal(answer.type, 'creativeReply');
  assert.equal(answer.ok, false);
  assert.ok(answer.message);
});

test('a creative started or given a note from the phone may notify it', async () => {
  const draft = { kind: 'video', brief: 'A trailer', processId: 'p', format: { width: 1920, height: 1080 } };
  first.post({ type: 'creativeStart', requestId: 'start', draft });
  const start = await until(() => posted.find(message => message.type === 'creativeStart'));
  bridge.forward({ type: 'creativeReply', requestId: start.requestId, ok: true, data: { id: 'c1', chatId: 'chat-1' } });
  assert.deepEqual(stored().phoneChats, ['chat-1']);

  bridge.forward({ type: 'creativeChanged', creative: { id: 'c2', chatId: 'chat-2' } });
  assert.deepEqual(stored().phoneChats, ['chat-1']);
  first.post({ type: 'creativeNote', requestId: 'note', id: 'c2', text: 'Bigger title' });
  const note = await until(() => posted.find(message => message.type === 'creativeNote'));
  bridge.forward({ type: 'creativeReply', requestId: note.requestId, ok: true });
  assert.deepEqual(stored().phoneChats, ['chat-1', 'chat-2']);
});

test('files need the token, a known name, and come in ranges', async () => {
  const media = join(root, 'home', 'creatives', creativeId, 'media');
  mkdirSync(media, { recursive: true });
  writeFileSync(join(media, `${fileId}.mp4`), '0123456789');
  writeFileSync(join(root, 'home', 'creatives', creativeId, 'creative.json'), '{}');
  const at = (path, key = token) => `http://127.0.0.1:${port}/apps/${key}/creatives/${path}`;
  const file = `${creativeId}/media/${fileId}.mp4`;

  const whole = await fetch(at(file));
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('access-control-allow-origin'), '*');
  assert.equal(whole.headers.get('content-type'), 'video/mp4');
  assert.equal(await whole.text(), '0123456789');

  const part = await fetch(at(file), { headers: { range: 'bytes=2-4' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 2-4/10');
  assert.equal(await part.text(), '234');

  const head = await fetch(at(file), { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '10');

  assert.equal((await fetch(at(file, 'wrong'))).status, 403);
  assert.equal((await fetch(at(file), { headers: { range: 'bytes=50-' } })).status, 416);
  for (const path of [`${creativeId}/creative.json`, `${creativeId}/media/..%2Fcreative.json`, `${creativeId}/media/creative.json`, `${creativeId}/layers/${fileId}.png`, '']) {
    assert.equal((await fetch(at(path))).status, 404, path);
  }
  assert.equal((await fetch(at(file), { method: 'POST' })).status, 404);
});
