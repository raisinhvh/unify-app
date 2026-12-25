import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID, webcrypto } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import WebSocket from 'ws';

const require = createRequire(import.meta.url);
async function load(entry, plugins = []) {
  const result = await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false, plugins });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, module, module.exports);
  return module.exports;
}
const mock = (filter, contents) => ({
  name: `mock${filter}`,
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter }, args => ({ path: args.path, namespace: `mock${filter}` }));
    pluginBuild.onLoad({ filter: /.*/, namespace: `mock${filter}` }, () => ({ contents, loader: 'js' }));
  },
});
const { RELAY_WORKER_SOURCE } = await load('src/main/companion/relayWorker.ts');
const { CompanionMailbox, mailboxKeys } = await load('src/main/companion/mailbox.ts');
const { relayOutdated } = await load('src/main/companion/relay.ts');
const { handleTodo } = await load('src/engine/host/todo.ts');
const { CompanionBridge } = await load('src/main/companion/index.ts', [
  mock(/^\.\/tunnel$/, `export class QuickTunnel {
    constructor(directory, onUrl) { this.onUrl = onUrl; }
    async start(port) { globalThis.__companionPort = port; this.onUrl('https://test.trycloudflare.com'); }
    stop() {}
  }`),
  mock(/^\.\/relay$/, `export const deployRelay = async () => { throw new Error('unused'); };
    export const publishRelay = async () => {};
    export const relayOutdated = async () => undefined;
    export const relayRequest = async (...args) => globalThis.__relay(...args);`),
]);

const subtle = webcrypto.subtle;
const sha = text => subtle.digest('SHA-256', new TextEncoder().encode(text));
const sha64 = async text => Buffer.from(await sha(text)).toString('base64url');
/** Exactly what the phone does, with WebCrypto. */
async function seal(token, ops) {
  const key = await subtle.importKey('raw', await sha('unify-mailbox-key:' + token), 'AES-GCM', false, ['encrypt']);
  const iv = randomBytes(12);
  const sealed = await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify({ v: 1, ops })));
  return Buffer.concat([iv, Buffer.from(sealed)]).toString('base64url');
}
const op = message => ({ id: randomUUID(), at: Date.now(), message });
const prompt = (chatId, text) => ({ type: 'sendPrompt', chatId, text });
const until = async check => {
  for (let tries = 0; !check(); tries++) {
    assert.ok(tries < 500, 'timed out');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

test('the Worker guards the mailbox and keeps the old routes', async () => {
  const worker = new Function(RELAY_WORKER_SOURCE.replace('export default', 'return'))();
  const store = new Map();
  const env = { HOSTS: {
    get: async key => store.get(key) ?? null,
    put: async (key, value, options) => { assert.equal(options.expirationTtl, 2592000); store.set(key, value); },
    delete: async key => { store.delete(key); },
    list: async ({ prefix }) => ({ keys: [...store.keys()].filter(name => name.startsWith(prefix)).map(name => ({ name })) }),
  } };
  const call = (path, method = 'GET', { body, headers } = {}) => worker.fetch(new Request(`https://relay.test${path}`, { method, body, headers }), env);
  const token = randomBytes(32).toString('base64url');
  const auth = await sha64('unify-mailbox-auth:' + token);
  const id = await sha64('unify-mailbox:' + auth);
  assert.deepEqual({ auth: mailboxKeys(token).auth, id: mailboxKeys(token).id }, { auth, id });
  const headers = { authorization: `Bearer ${auth}` };
  const device = randomUUID();
  const box = `/v1/mail/${id}/${device}`;

  assert.equal((await call(box, 'PUT', { body: 'sealed', headers })).status, 204);
  assert.deepEqual(await (await call(`/v1/mail/${id}`, 'GET', { headers })).json(), { boxes: [{ device, body: 'sealed' }] });
  for (const wrong of [{}, { authorization: `Bearer ${await sha64('other')}` }]) {
    for (const [path, method] of [[`/v1/mail/${id}`, 'GET'], [box, 'PUT'], [box, 'DELETE']]) {
      assert.equal((await call(path, method, { headers: wrong })).status, 403);
    }
  }
  assert.equal((await call(box, 'PUT', { body: 'x', headers: { ...headers, 'content-length': '10000001' } })).status, 413);
  assert.equal((await call(box, 'PUT', { body: 'x'.repeat(10_000_001), headers })).status, 413);
  assert.equal((await call(`/v1/mail/${id}/not-a-device`, 'PUT', { body: 'x', headers })).status, 404);
  assert.equal((await call('/v1/mail/short', 'GET', { headers })).status, 404);
  assert.equal(store.get(`mail:${id}:${device}`), 'sealed');
  assert.equal((await call(box, 'DELETE', { headers })).status, 204);
  assert.equal(store.size, 0);

  const options = await call(box, 'OPTIONS');
  assert.equal(options.status, 204);
  assert.match(options.headers.get('access-control-allow-methods'), /DELETE/);
  assert.match(options.headers.get('access-control-allow-headers'), /authorization/);
  assert.deepEqual(await (await call('/v1/version')).json(), { version: 2 });
  assert.equal(await (await call('/v1/health')).text(), 'ok');
  const key = await sha64('unify-relay:' + token);
  const publish = body => call(`/v1/hosts/${key}`, 'PUT', { body: JSON.stringify(body) });
  assert.equal((await publish({ token, url: 'wss://abc.trycloudflare.com/ws' })).status, 204);
  assert.equal((await publish({ token: 'other', url: 'wss://abc.trycloudflare.com/ws' })).status, 403);
  assert.equal((await publish({ token, url: 'wss://example.com/ws' })).status, 400);
  assert.equal((await (await call(`/v1/hosts/${key}`)).json()).url, 'wss://abc.trycloudflare.com/ws');
});

test('an old Worker is told apart from an unreachable one', async () => {
  const answer = (status, body = '') => async () => ({ status, body });
  assert.equal(await relayOutdated('https://relay.test', answer(404)), true);
  assert.equal(await relayOutdated('https://relay.test', answer(200, '{"version":1}')), true);
  assert.equal(await relayOutdated('https://relay.test', answer(200, '{"version":2}')), false);
  assert.equal(await relayOutdated('https://relay.test', answer(500)), undefined);
  assert.equal(await relayOutdated('https://relay.test', async () => { throw new Error('offline'); }), undefined);
});

test('the mailbox skips hostile boxes and deletes only a settled one', async t => {
  const token = randomBytes(32).toString('base64url');
  const [good, forged, huge] = [randomUUID(), randomUUID(), randomUUID()];
  const ops = [op(prompt('chat', 'hello'))];
  const boxes = [
    { device: forged, body: await seal('another pairing', ops) },
    { device: huge, body: 'A'.repeat(10_000_001) },
    { device: '../hosts', body: await seal(token, ops) },
    null,
    { device: good, body: await seal(token, ops) },
  ];
  const deleted = [];
  const applied = [];
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const mailbox = new CompanionMailbox(() => ({ relayUrl: 'https://relay.test', token }), async list => { applied.push(list); return true; }, async (url, method) => {
    if (method === 'DELETE') deleted.push(url.split('/').pop());
    return { status: 200, body: JSON.stringify({ boxes }) };
  });
  await mailbox.check();
  assert.deepEqual(applied, [ops]);
  await mailbox.check();
  assert.deepEqual(deleted, []);
  now += 3 * 60_000;
  await mailbox.check();
  assert.deepEqual(deleted, [good]);
  assert.equal(applied.length, 1);
  const broken = new CompanionMailbox(() => ({ relayUrl: 'https://relay.test', token }), async () => true, async () => ({ status: 200, body: 'not json' }));
  await broken.check();
});

test('ops run once and in order, whether they come by relay, socket or again after a restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'companion-mailbox-test-'));
  const token = randomBytes(32).toString('base64url');
  writeFileSync(join(directory, 'companion.json'), JSON.stringify({ enabled: true, token, cloudflare: { accountId: 'a', accountName: 'A', relayUrl: 'https://relay.test' } }));
  const chatId = randomUUID();
  const ops = [
    op({ type: 'newSession', background: true, id: chatId }),
    op(prompt(chatId, 'first')),
    op({ type: 'approvalResponse', id: 'x' }),
    op({ type: 'cancel', chatId }),
    op({ type: 'sendPrompt', text: 'no chat' }),
    op({ type: 'openFile', path: 'x' }),
    op(prompt(chatId, 'second')),
  ];
  const body = await seal(token, ops);
  const device = randomUUID();
  globalThis.__relay = async () => ({ status: 200, body: JSON.stringify({ boxes: [{ device, body }] }) });
  const posts = [];
  let refusals = 2;
  const post = message => {
    if (message.type === 'loadChat') return true;
    // The engine is still starting.
    if (refusals-- > 0) return false;
    posts.push(message);
    return true;
  };
  const sockets = [];
  const sendDirect = async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${globalThis.__companionPort}/ws`);
    sockets.push(socket);
    const received = [];
    socket.on('message', raw => received.push(JSON.parse(raw.toString())));
    await new Promise(resolve => socket.once('open', resolve));
    socket.send(JSON.stringify({ type: 'hello', token, device: 'Phone', protocol: 1 }));
    socket.send(JSON.stringify({ type: 'outbox', ops }));
    await until(() => received.some(message => message.type === 'outboxAck'));
    return received.find(message => message.type === 'outboxAck').ids;
  };
  let bridge = new CompanionBridge(directory, directory, 'test', post);
  try {
    await bridge.setEnabled(true);
    await until(() => posts.length === 3);
    assert.deepEqual(posts.map(message => message.text ?? message.type), ['newSession', 'first', 'second']);
    assert.deepEqual(posts.slice(1).map(message => [message.chatId, message.mode]), [[chatId, 'queue'], [chatId, 'queue']]);
    assert.deepEqual(await sendDirect(), ops.map(item => item.id));
    bridge.stop();
    bridge = new CompanionBridge(directory, directory, 'test', post);
    await bridge.setEnabled(true);
    assert.deepEqual(await sendDirect(), ops.map(item => item.id));
    assert.equal(posts.length, 3);
  }
  finally {
    for (const socket of sockets) socket.terminate();
    bridge.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('an offline copy reaches only the phone that asked, one chat at a time', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'companion-mailbox-test-'));
  let bridge;
  const loads = [];
  bridge = new CompanionBridge(directory, directory, 'test', message => {
    if (message.type !== 'loadChat') return true;
    const sessionId = message.sessionId;
    loads.push(sessionId);
    setImmediate(() => {
      bridge.forward({ type: 'timelineState', sessionId, timeline: [] });
      bridge.forward({ type: 'assistantDelta', sessionId: 'live', entryId: 'e', text: 'live' });
      bridge.forward({ type: 'assistantDelta', sessionId, entryId: 'e', text: 'Hel' });
      bridge.forward({ type: 'assistantDelta', sessionId, entryId: 'e', text: 'lo' });
      bridge.forward({ type: 'chatLoaded', sessionId });
    });
    return true;
  });
  const sockets = [];
  try {
    await bridge.setEnabled(true);
    const { token } = JSON.parse(require('node:fs').readFileSync(join(directory, 'companion.json'), 'utf8'));
    const connect = async () => {
      const socket = new WebSocket(`ws://127.0.0.1:${globalThis.__companionPort}/ws`);
      sockets.push(socket);
      const received = [];
      socket.on('message', raw => received.push(JSON.parse(raw.toString())));
      await new Promise(resolve => socket.once('open', resolve));
      socket.send(JSON.stringify({ type: 'hello', token, device: 'Phone', protocol: 1 }));
      await until(() => received.length);
      return { socket, received };
    };
    const asking = await connect();
    const watching = await connect();
    watching.socket.send(JSON.stringify({ type: 'subscribe', chatId: 'live' }));
    await until(() => loads.length === 1);
    loads.length = 0;
    asking.socket.send(JSON.stringify({ type: 'offlineChats', chatIds: ['one', 'two', 'one', 7, ''] }));
    await until(() => asking.received.filter(message => message.type === 'offlineChat').length === 2);
    assert.deepEqual(loads, ['one', 'two']);
    const [first] = asking.received.filter(message => message.type === 'offlineChat');
    assert.equal(first.chatId, 'one');
    assert.deepEqual(first.messages.map(message => message.type), ['timelineState', 'assistantDelta', 'chatLoaded']);
    assert.equal(first.messages[1].text, 'Hello');
    assert.equal(asking.received.some(message => message.type === 'host'), false);
    assert.equal(watching.received.some(message => message.type === 'offlineChat' || message.message?.sessionId === 'one'), false);
  }
  finally {
    for (const socket of sockets) socket.terminate();
    bridge.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('only a finished turn pushes to the phone, not every idle chat', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'companion-mailbox-test-'));
  const chatId = randomUUID();
  const subscriptions = { Phone: { endpoint: 'https://push.test', keys: { p256dh: 'x', auth: 'x' } } };
  writeFileSync(join(directory, 'companion.json'), JSON.stringify({ enabled: false, token: randomBytes(32).toString('base64url'), phoneChats: [chatId], subscriptions }));
  const pushed = [];
  t.mock.method(require('web-push'), 'sendNotification', async (_subscription, payload) => { pushed.push(JSON.parse(payload)); });
  const bridge = new CompanionBridge(directory, directory, 'test', () => true);
  try {
    bridge.forward({ type: 'runState', sessionId: chatId, state: 'thinking' });
    bridge.forward({ type: 'runState', sessionId: chatId, state: 'idle' });
    bridge.forward({ type: 'turnFinished', sessionId: 'a chat the phone never used' });
    assert.equal(pushed.length, 0);
    bridge.forward({ type: 'turnFinished', sessionId: chatId });
    assert.deepEqual(pushed.map(payload => [payload.kind, payload.chatId]), [['done', chatId]]);
  }
  finally {
    bridge.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});

function todoHost(sessions) {
  const state = new Map();
  const host = {
    context: { globalState: { get: (key, fallback) => state.get(key) ?? fallback, update: async (key, value) => { state.set(key, value); } } },
    sidebar: { messages: [], postMessage(message) { this.messages.push(message); } },
    deletedSessions: new Set(),
    sessions: () => sessions,
    prompts: [],
    sendPrompt: async (...args) => { host.prompts.push(args); },
    postTodos: () => {},
    todoBoards: () => state.get('unify.todoBoards') ?? [],
    board: () => host.todoBoards()[0].sections,
    seed: section => state.set('unify.todoBoards', [{ project: process.cwd(), sections: [section] }]),
  };
  return host;
}

test('todoAdd keeps the phone\'s item id and never adds it twice', async () => {
  const host = todoHost([]);
  const itemId = randomUUID();
  const add = message => handleTodo.call(host, { type: 'todoAdd', project: process.cwd(), ...message });
  await add({ text: 'Call', itemId });
  await add({ text: 'Call', itemId });
  await add({ text: 'Other', itemId: 'not-a-uuid' });
  assert.deepEqual(host.board()[0].items.map(item => item.text), ['Call', 'Other']);
  assert.equal(host.board()[0].items[0].id, itemId);
  assert.notEqual(host.board()[0].items[1].id, 'not-a-uuid');
});

test('todoReport unticks the item and queues a fix in its chat', async () => {
  const sessions = [{ id: 'chat' }];
  const host = todoHost(sessions);
  const child = { id: 'child', text: 'Turrets fire', done: true, children: [] };
  host.seed({ id: 'chat', title: 'Chat', updatedAt: Date.now(), items: [{ id: 'parent', text: 'Match', done: true, children: [child] }] });
  const report = () => handleTodo.call(host, { type: 'todoReport', project: process.cwd(), sectionId: 'chat', itemId: 'child', note: 'Still silent' });
  await report();
  assert.equal(host.board()[0].items[0].done, false);
  assert.equal(host.board()[0].items[0].children[0].done, false);
  const [text, images, , , mode, target] = host.prompts[0];
  assert.match(text, /Match[\s\S]*Turrets fire/);
  assert.match(text, /\n\nWhat I saw: Still silent\n\n/);
  assert.deepEqual([images, mode, target], [undefined, 'queue', { chatId: 'chat' }]);

  sessions.length = 0;
  await report();
  assert.equal(host.prompts.length, 1);
  assert.match(host.sidebar.messages.at(-1).message, /deleted/);
  await handleTodo.call(host, { type: 'todoReport', project: process.cwd(), sectionId: 'own', itemId: 'child' });
  assert.equal(host.prompts.length, 1);
});

test('a box sealed by the phone code opens with the PC code', async () => {
  const phone = await load('src/companion/bridge/offlineCore.ts');
  const pc = await load('src/main/companion/mailbox.ts');
  const phoneKeys = await phone.mailboxKeys('shared-token');
  const pcKeys = pc.mailboxKeys('shared-token');
  assert.equal(phoneKeys.id, pcKeys.id);
  assert.equal(phoneKeys.auth, pcKeys.auth);
  const ops = [op(prompt('chat', 'héllo 🚀'))];
  const body = await phone.sealBox(phoneKeys.key, ops);
  assert.deepEqual(pc.openBox(body, pcKeys.key), ops);
  assert.equal(pc.openBox(body, pc.mailboxKeys('other-token').key), undefined);
});
