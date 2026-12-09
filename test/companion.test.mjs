import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import webpush from 'web-push';

const require = createRequire(import.meta.url);
async function load(entry, plugins = []) {
  const result = await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false, plugins });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, module, module.exports);
  return module.exports;
}
const { CompanionCache, shouldForward, allowedPost } = await load('src/main/companion/cache.ts');
const { pairUrl } = await load('src/main/companion/index.ts');
const { relayKey, deployRelay } = await load('src/main/companion/relay.ts');
const { RELAY_WORKER_SOURCE } = await load('src/main/companion/relayWorker.ts');

test('forwarding and ordered snapshot', () => {
  const cache = new CompanionCache();
  cache.record({ type: 'runState', sessionId: 'a', state: 'thinking' });
  cache.record({ type: 'sessionState', sessions: [] });
  cache.record({ type: 'approvalRequest', sessionId: 'a', id: 'approval' });
  assert.deepEqual(cache.snapshot().map(message => message.type), ['sessionState', 'runState', 'approvalRequest']);
  assert.equal(shouldForward({ type: 'assistantDelta', sessionId: 'a' }, 'b'), false);
  assert.equal(shouldForward({ type: 'assistantDelta', sessionId: 'a' }, 'a'), true);
  assert.equal(shouldForward({ type: 'uiRequest' }, 'a'), false);
  cache.record({ type: 'approvalResolved', id: 'approval' });
  assert.equal(cache.snapshot().length, 2);
});

test('all renderer global state is forwarded and replayed to a new phone', () => {
  const cache = new CompanionCache();
  const globalStates = [
    'sessionState', 'accountState', 'accountsState', 'usageState', 'agentRoster',
    'approvalState', 'modelState', 'slashCommandsState', 'scheduledPromptsState',
    'subagentProfilesState', 'toolpacksState', 'instructionsState', 'customizeState',
    'syncState', 'unifyFeaturesState', 'githubState',
  ];
  for (const type of globalStates) {
    const message = { type, marker: type };
    assert.equal(shouldForward(message, null), true, type);
    cache.record(message);
  }
  cache.record({ type: 'accountsState', marker: 'latest', cursor: { connected: true } });
  assert.deepEqual(cache.snapshot().map(message => message.type), globalStates);
  assert.equal(cache.snapshot().find(message => message.type === 'accountsState').marker, 'latest');
  for (const type of ['progressNotice', 'shutdownArmed', 'shutdownCountdown', 'shutdownWaiting', 'shutdownCancelled', 'shutdownFailed']) {
    assert.equal(shouldForward({ type }, null), true, type);
    assert.equal(cache.snapshot().some(message => message.type === type), false);
  }
  // Only the latest armed shutdown state is replayed, after the global states.
  cache.record({ type: 'shutdownArmed', armed: true });
  cache.record({ type: 'shutdownCountdown', secondsLeft: 42 });
  assert.deepEqual(cache.snapshot().filter(message => message.type.startsWith('shutdown')), [{ type: 'shutdownCountdown', secondsLeft: 42 }]);
  cache.record({ type: 'shutdownCancelled' });
  assert.equal(cache.snapshot().some(message => message.type.startsWith('shutdown')), false);
  assert.equal(shouldForward({ type: 'timelineState', sessionId: 'another' }, 'selected'), false);
});

test('successful tunnel URL clears an earlier tunnel error', async () => {
  const tunnelPlugin = {
    name: 'mock-companion-tunnel',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /^\.\/tunnel$/ }, () => ({ path: 'tunnel', namespace: 'mock-tunnel' }));
      pluginBuild.onLoad({ filter: /.*/, namespace: 'mock-tunnel' }, () => ({
        contents: `export class QuickTunnel {
          constructor(directory, onUrl, onProgress, onError) { this.onUrl = onUrl; this.onError = onError; }
          async start() { this.onError('Disconnected'); this.onUrl('https://reconnected.trycloudflare.com'); }
          stop() {}
        }`,
        loader: 'js',
      }));
    },
  };
  const { CompanionBridge } = await load('src/main/companion/index.ts', [tunnelPlugin]);
  const directory = mkdtempSync(join(tmpdir(), 'companion-test-'));
  const bridge = new CompanionBridge(directory, directory, 'test', () => {});
  try {
    await bridge.setEnabled(true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(bridge.getStatus().state, 'online');
    assert.equal(bridge.getStatus().error, undefined);
  } finally {
    bridge.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('allowed posts enforce background creation and target chat', () => {
  assert.equal(allowedPost({ type: 'newSession', id: randomUUID(), background: true }), true);
  assert.equal(allowedPost({ type: 'newSession' }), false);
  assert.equal(allowedPost({ type: 'sendPrompt', prompt: 'hi' }), false);
  assert.equal(allowedPost({ type: 'renameSession', name: '   ' }), false);
  assert.equal(allowedPost({ type: 'sendPrompt', chatId: 'a', prompt: 'hi' }), true);
  assert.equal(allowedPost({ type: 'setUnifyFeature', id: 'power.shutdownWhenIdle', value: true }), true);
  assert.equal(allowedPost({ type: 'setUnifyFeature', id: 'power.shutdownWhenIdle', value: 'yes' }), false);
  assert.equal(allowedPost({ type: 'setUnifyFeature', id: 'agents.noQuestions', value: true }), false);
  assert.equal(allowedPost({ type: 'cancelShutdown' }), true);
});

test('pair fragment encodes token and websocket URL', () => {
  const url = pairUrl('https://test.trycloudflare.com', 'secret', 'Desktop');
  const payload = JSON.parse(Buffer.from(url.split('#pair=')[1], 'base64url').toString());
  assert.deepEqual(payload, { u: 'wss://test.trycloudflare.com/ws', t: 'secret', n: 'Desktop', v: 1 });
});

test('relay key matches Web Crypto and pair link includes relay only when connected', async () => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('unify-relay:secret'));
  assert.equal(relayKey('secret'), Buffer.from(digest).toString('base64url'));
  const payload = JSON.parse(Buffer.from(pairUrl('https://test.trycloudflare.com', 'secret', 'PC', 'https://relay.workers.dev').split('#pair=')[1], 'base64url'));
  assert.equal(payload.r, 'https://relay.workers.dev');
});

test('relay Worker validates writes, reads KV, and sends CORS', async () => {
  const worker = (await import(`data:text/javascript;base64,${Buffer.from(RELAY_WORKER_SOURCE).toString('base64')}`)).default;
  const records = new Map();
  const env = { HOSTS: { get: async key => records.get(key) ?? null, put: async (key, value, options) => { assert.equal(options.expirationTtl, 2592000); records.set(key, value); } } };
  const request = (path, method = 'GET', body) => worker.fetch(new Request(`https://relay.workers.dev${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), env);
  const key = relayKey('secret');
  assert.equal(await (await request('/v1/health')).text(), 'ok');
  assert.equal((await request('/v1/hosts/missing')).status, 404);
  assert.equal((await request('/elsewhere')).status, 404);
  assert.equal((await request('/v1/hosts/' + key, 'PUT', { token: 'wrong', url: 'wss://test.trycloudflare.com/ws' })).status, 403);
  assert.equal((await request('/v1/hosts/' + key, 'PUT', { token: 'secret', url: 'https://evil.example/ws' })).status, 400);
  assert.equal((await request('/v1/hosts/' + key, 'PUT', { token: 'secret', url: 'wss://test.trycloudflare.com/ws' })).status, 204);
  const response = await request('/v1/hosts/' + key);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.equal((await response.json()).url, 'wss://test.trycloudflare.com/ws');
  assert.equal((await request('/v1/health', 'OPTIONS')).status, 204);
});

test('deploy relay creates missing workers.dev subdomain and binds KV', async () => {
  const original = globalThis.fetch;
  const steps = [];
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), ...init });
    if (String(url).endsWith('/v1/health')) return new Response('ok');
    if (String(url).endsWith('/accounts')) return Response.json({ success: true, result: [{ id: 'account', name: 'My account' }] });
    if (String(url).endsWith('/workers/subdomain') && (!init.method || init.method === 'GET')) return Response.json({ success: false, errors: [{ message: 'not found' }] }, { status: 404 });
    if (String(url).endsWith('/workers/subdomain')) return Response.json({ success: true, result: { subdomain: JSON.parse(init.body).subdomain } });
    if (String(url).includes('/storage/kv/namespaces') && (!init.method || init.method === 'GET')) return Response.json({ success: true, result: [] });
    if (String(url).includes('/storage/kv/namespaces')) return Response.json({ success: true, result: { id: 'namespace' } });
    return Response.json({ success: true, result: {} });
  };
  try {
    const result = await deployRelay('private-api-token', step => steps.push(step));
    assert.equal(result.accountName, 'My account');
    assert.match(result.relayUrl, /^https:\/\/unify-companion-relay\.unify-[a-z0-9]{8}\.workers\.dev$/);
    assert.deepEqual(steps, ['Checking token', 'Setting up workers.dev', 'Creating storage', 'Deploying relay']);
    assert.ok(!calls.some(call => call.url.endsWith('/v1/health')), 'connect must not poll the new relay address');
    const upload = calls.find(call => call.method === 'PUT' && call.url.includes('/workers/scripts/'));
    const metadata = JSON.parse(await upload.body.get('metadata').text());
    assert.deepEqual(metadata.bindings, [{ type: 'kv_namespace', name: 'HOSTS', namespace_id: 'namespace' }]);
    assert.equal(upload.headers.Authorization, 'Bearer private-api-token');
    assert.equal((await upload.body.get('worker.js').text()), RELAY_WORKER_SOURCE);
  } finally { globalThis.fetch = original; }
});

test('web-push encrypts aes128gcm payload', async () => {
  const { generateKeyPairSync, hkdfSync, createDecipheriv, createECDH } = await import('node:crypto');
  const receiver = createECDH('prime256v1');
  receiver.generateKeys();
  const subscription = { endpoint: 'https://example.org/push', keys: { p256dh: receiver.getPublicKey().toString('base64url'), auth: Buffer.from('0123456789abcdef').toString('base64url') } };
  const request = webpush.generateRequestDetails(subscription, 'hello', { vapidDetails: { subject: 'mailto:test@example.com', ...webpush.generateVAPIDKeys() } });
  const body = Buffer.from(request.body);
  const salt = body.subarray(0, 16);
  const publicKey = body.subarray(21, 86);
  const ciphertext = body.subarray(86);
  const shared = receiver.computeSecret(publicKey);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), receiver.getPublicKey(), publicKey]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, Buffer.from(subscription.keys.auth, 'base64url'), keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(-16));
  const plain = Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]);
  assert.equal(plain.subarray(0, -1).toString(), 'hello');
});
