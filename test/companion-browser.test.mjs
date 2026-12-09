import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const bundle = await build({ entryPoints: ['src/main/companion/index.ts'], bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false });
const module = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(require, module, module.exports);
const { CompanionBridge } = module.exports;

class FakeSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent = [];
  send(value) { this.sent.push(JSON.parse(value)); }
  close() { this.readyState = 3; this.emit('close'); }
  message(value) { this.emit('message', Buffer.from(JSON.stringify(value))); }
}

test('authenticated browser envelopes, backpressure, and disconnect cleanup', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'companion-browser-'));
  const bridge = new CompanionBridge(directory, directory, 'test', () => {});
  const events = [];
  let onState;
  const host = {
    state(chatId) { return { chatId, open: true }; },
    onState(listener) { onState = listener; return () => {}; },
    watchRemote(...args) { events.push(['watch', ...args]); },
    setRemoteViewport(...args) { events.push(['viewport', ...args]); },
    userCommand(...args) { events.push(['command', ...args]); },
    async userInput(...args) { events.push(['input', ...args]); return { editable: true }; },
  };
  bridge.attachBrowser(host);
  const stranger = new FakeSocket();
  bridge.connect(stranger);
  const socket = new FakeSocket();
  bridge.connect(socket);
  try {
    // Browser envelopes before hello are refused like any other: the phone is dropped and nothing reaches the host.
    stranger.message({ type: 'browserWatch', chatId: 'chat', watching: true });
    assert.equal(events.length, 0);
    assert.equal(stranger.sent[0]?.type, 'denied');
    socket.message({ type: 'hello', token: bridge.data.token, protocol: 1, device: 'test' });
    socket.message({ type: 'subscribe', chatId: 'chat' });
    assert.ok(socket.sent.some(item => item.type === 'browserState'));
    socket.message({ type: 'browserWatch', chatId: 'chat', watching: true });
    const sendFrame = events.at(-1)[3];
    sendFrame('data:image/jpeg;base64,a');
    assert.ok(socket.sent.some(item => item.type === 'browserFrame'));
    socket.bufferedAmount = 1_000_001;
    const count = socket.sent.length;
    sendFrame('data:image/jpeg;base64,b');
    assert.equal(socket.sent.length, count);
    socket.message({ type: 'browserViewport', chatId: 'chat', viewport: { width: 390, height: 700 } });
    socket.message({ type: 'browserCommand', chatId: 'chat', command: { type: 'fillLogin', entryId: 'secret' } });
    assert.equal(events.some(item => item[0] === 'command'), false);
    socket.message({ type: 'browserInput', chatId: 'chat', input: { type: 'tap', x: 0.5, y: 0.5 } });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(socket.sent.some(item => item.type === 'browserFocus' && item.editable));
    onState({ chatId: 'chat', open: true });
    assert.equal(socket.sent.at(-1).type, 'browserState');
    socket.close();
    assert.ok(events.some(item => item[0] === 'watch' && item[3] === undefined));
    assert.ok(events.some(item => item[0] === 'viewport' && item[3] === null));
  } finally {
    bridge.stop();
    rmSync(directory, { recursive: true, force: true });
  }
});
