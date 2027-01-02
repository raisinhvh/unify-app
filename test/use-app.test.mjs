import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { appTool, callApp } from '../dist/apps/tool.mjs';
import { creativeCard } from '../dist/creatives/card.mjs';

// Which apps are on; the bundle reads it from here.
globalThis.useAppFeatures = { 'apps.creatives': true };

// The real host methods, with settings in memory so the test never reads the user's own.
const settingsFile = resolve('src/engine/unify/settings');
const source = await readFile('src/engine/extension.ts', 'utf8');
const bundle = await build({
  stdin: {
    contents: [
      source,
      'export { ExtensionHost };',
      'export { appTools } from "./host/apps";',
      'export { takeUnifyNotes } from "./delegate/messaging";',
      'export { agentWorkChanged, agentWorkRemoved } from "./host/creativesApp";',
    ].join('\n'),
    resolveDir: resolve('src/engine'),
    loader: 'ts',
  },
  bundle: true, loader: { '.sh': 'text', '.py': 'text' }, write: false, platform: 'node', format: 'esm',
  logOverride: { 'import-is-undefined': 'silent' },
  plugins: [{ name: 'stubs', setup(builder) {
    builder.onResolve({ filter: /^vscode$/ }, () => ({ path: 'vscode', namespace: 'stub' }));
    builder.onResolve({ filter: /settings$/ }, args => resolve(args.resolveDir, args.path) === settingsFile ? { path: 'settings', namespace: 'settings-stub' } : undefined);
    builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const workspace = { isTrusted: true }; export const window = {}; export const Uri = { file: path => ({ fsPath: path }) };' }));
    builder.onLoad({ filter: /.*/, namespace: 'settings-stub' }, () => ({ contents: [
      'export const ENGINE_FEATURE_DEFAULTS = {};',
      'export function unifyHome() { return process.cwd(); }',
      'export function resetUnifySettingsCache() {}',
      'export function getUnifyFeature(id) { return globalThis.useAppFeatures[id]; }',
      'export function allUnifyFeatures() { return {}; }',
      'export function setUnifyFeature() {}',
      'export function onUnifyFeatureChange() { return () => {}; }',
    ].join('\n') }));
  } }],
});
const { ExtensionHost, appTools, takeUnifyNotes, agentWorkChanged, agentWorkRemoved } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const wait = ms => new Promise(done => setTimeout(done, ms));

function setup(t, { running = false, record = {} } = {}) {
  const chat = {
    running, jobActive: false, record: { id: 'chat', name: 'Chat', provider: 'claude-cli', ...record },
    cli: { waitingOnBackground: () => false },
  };
  const sent = [];
  const prompts = [];
  const host = Object.create(ExtensionHost.prototype);
  Object.assign(host, {
    chats: new Map([['chat', chat]]), deletedSessions: new Set(), promptStarts: new Map(), messageWakes: new Map(),
    output: { appendLine() {} },
    sidebar: { postMessage: message => sent.push(message) },
    sessions: () => [{ id: 'chat' }],
    jobReadOnly: () => false,
    guarded: run => run(),
    sendPrompt: async (...args) => { prompts.push(args); },
  });
  t.after(() => takeUnifyNotes('chat'));
  return { host, chat, sent, prompts, cards: () => sent.filter(message => message.type === 'appEvent').map(message => message.card) };
}

const card = (extra = {}) => ({ id: 'one', app: 'creatives', state: 'running', title: 'Golem', status: 'Starting', startedAt: 1, ...extra });

const creative = (extra = {}) => ({
  id: 'one', chatId: 'its-chat', startedBy: { chatId: 'chat', awaiting: true }, kind: 'thumbnail', name: 'Golem', brief: 'x',
  processId: '', processName: '', format: { id: 'wide', label: 'Wide 16:9', width: 1920, height: 1080 }, status: 'working',
  createdAt: 100, updatedAt: 900, revision: 1, subjects: [], checks: [], milestones: [], notes: [],
  steps: [{ id: 's', label: 'Added the sky', at: 500 }], ...extra,
});

test('the tool lists every app with its actions, and answers mistakes in words', async () => {
  const app = {
    id: 'maps', name: 'Maps', description: 'draws a map.',
    actions: [
      { name: 'start', usage: 'start {place}: draws it', run: async (caller, input) => ({ text: `${caller} ${input.place}` }) },
      { name: 'fail', usage: 'fail {}: fails', run: async () => { throw new Error('No map today.'); } },
    ],
  };
  const tool = appTool([app]);
  assert.match(tool.description, /maps: draws a map\.\n- start \{place\}: draws it/);
  assert.deepEqual(tool.inputSchema.properties.app.enum, ['maps']);
  assert.deepEqual(await callApp([app], 'me', { app: 'maps', action: 'start', input: { place: 'Rome' } }), { text: 'me Rome' });
  for (const [args, answer] of [
    [{ app: 'nope', action: 'start' }, /Available: maps/],
    [{ app: 'maps', action: 'nope' }, /start \{place\}/],
    [{ app: 'maps', action: 'start', input: 'Rome' }, /must be an object/],
    [{ app: 'maps', action: 'fail' }, /No map today/],
  ]) {
    const result = await callApp([app], 'me', args);
    assert.equal(result.isError, true);
    assert.match(result.text, answer);
  }
});

test('a creative as a card: what it does now, and how it ended', () => {
  const working = creativeCard(creative({ now: 'Painting the golem' }));
  assert.deepEqual([working.state, working.status, working.endedAt], ['running', 'Painting the golem', undefined]);
  const done = creativeCard(creative({ status: 'done' }));
  // Renaming it later does not make the work longer.
  assert.deepEqual([done.state, done.status, done.startedAt, done.endedAt], ['done', 'The picture is ready', 100, 500]);
  assert.deepEqual([creativeCard(creative({ status: 'error', problem: 'No model.' })).state, creativeCard(creative({ status: 'waiting' })).state], ['failed', 'waiting']);
});

test('a card shows a new state at once, progress bundled, and nothing twice', async t => {
  const { host, cards } = setup(t);
  host.showAppCard('chat', card());
  host.showAppCard('chat', card({ status: 'a' }));
  host.showAppCard('chat', card({ status: 'b' }));
  assert.deepEqual(cards().map(item => item.status), ['Starting']);
  await wait(320);
  assert.deepEqual(cards().map(item => item.status), ['Starting', 'b']);
  host.showAppCard('chat', card({ status: 'c' }));
  host.showAppCard('chat', card({ status: 'Ready', state: 'done' }));
  await wait(320);
  assert.deepEqual(cards().map(item => item.status), ['Starting', 'b', 'Ready']);
  host.showAppCard('chat', card({ status: 'Ready', state: 'done' }));
  host.showAppCard('gone', card({ id: 'two' }));
  await wait(320);
  assert.equal(cards().length, 3);
});

test('news wakes an idle chat once, a working one hears it with its next tool result', t => {
  const idle = setup(t);
  idle.host.tellAppNews('chat', 'creatives:one', 'It is finished.');
  assert.equal(idle.prompts.length, 1);
  assert.deepEqual(idle.prompts[0].at(-1), { internal: true });
  assert.ok(idle.chat.unannounced, 'the user is notified of the answer');
  assert.deepEqual(takeUnifyNotes('chat'), ['It is finished.']);
  assert.equal(idle.host.wakeForApps(idle.chat), false);

  const busy = setup(t, { running: true });
  busy.host.tellAppNews('chat', 'creatives:one', 'It is finished.');
  assert.equal(busy.prompts.length, 0);
  busy.chat.running = false;
  assert.equal(busy.host.wakeForApps(busy.chat), true, 'the turn ended before it heard');
  takeUnifyNotes('chat');

  const aside = setup(t);
  aside.host.tellAppNews('chat', 'creatives:one', 'The user stopped it.', true);
  assert.equal(aside.prompts.length, 0);
});

test('the end of a creative is told with its picture, a stop by the user only on the side', t => {
  const folder = mkdtempSync(join(tmpdir(), 'unify-apps-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, 'final.png'), 'x');
  const { host, prompts, cards } = setup(t);
  const changed = extra => agentWorkChanged(host, { creative: creative(extra), folder });

  assert.equal(changed(), false);
  assert.equal(changed({ status: 'paused' }), false);
  assert.equal(changed({ status: 'paused' }), false);
  assert.equal(prompts.length, 0);
  assert.match(takeUnifyNotes('chat').join(), /was stopped by the user/);
  assert.equal(changed({ status: 'working' }), false);
  assert.equal(changed({ status: 'done', final: { file: 'final.png', width: 1, height: 1 } }), true);
  assert.equal(prompts.length, 1);
  const [news] = takeUnifyNotes('chat');
  assert.ok(news.includes('is finished') && news.includes(join(folder, 'final.png')), news);
  assert.equal(changed({ status: 'error', problem: 'No model.' }), true);
  assert.match(takeUnifyNotes('chat')[0], /stopped before it was finished: No model\./);
  // Already told.
  assert.equal(changed({ status: 'done', startedBy: { chatId: 'chat' } }), false);
  assert.deepEqual(takeUnifyNotes('chat'), []);

  agentWorkRemoved(host, { creative: creative({ status: 'working' }), folder });
  assert.deepEqual([cards().at(-1).state, cards().at(-1).status], ['stopped', 'Deleted']);
  assert.match(takeUnifyNotes('chat')[0], /the user deleted/);
});

test('the tool reaches the manager for the chat that asks, and not from a creative', async t => {
  const { host, chat } = setup(t, { record: { project: { name: 'Game', path: 'C:/game' } } });
  const drafts = [];
  const work = { creative: creative(), folder: '.' };
  const agent = {
    start: async draft => { drafts.push(draft); return work; },
    list: () => [work],
    styles: async () => ({ usable: [{ id: 'bold', name: 'Bold', kind: 'video', description: 'Loud' }], broken: [] }),
  };
  host.creativesManager = async () => ({ forAgent: id => { assert.equal(id, 'chat'); return agent; } });
  const use = (action, input) => host.useApp(chat, { app: 'creatives', action, input });

  assert.match((await use('start', { brief: 'A golem', format: 'tall' })).text, /Started "Golem" \(id one\)/);
  assert.deepEqual([drafts[0].kind, drafts[0].project.path, drafts[0].format.height > drafts[0].format.width], ['thumbnail', 'C:/game', true]);
  await use('start', { brief: 'A golem', style: 'bold' });
  assert.deepEqual([drafts[1].kind, drafts[1].processId], ['video', 'bold']);
  for (const [input, answer] of [
    [{}, /"brief" is missing/],
    [{ brief: 'x', kind: 'song' }, /"thumbnail" or "video"/],
    [{ brief: 'x', format: 'round' }, /no format "round"/],
    [{ brief: 'x', style: 'calm' }, /no style "calm"[^]*Bold \(video\)/],
    [{ brief: 'x', style: 'bold', kind: 'thumbnail' }, /is for a video/],
  ]) {
    const result = await use('start', input);
    assert.equal(result.isError, true);
    assert.match(result.text, answer);
  }
  assert.match((await use('status')).text, /Golem \(id one, thumbnail, 1920 x 1080\): running\. Added the sky/);
  assert.equal((await use('status', { id: 'nope' })).isError, true);
  host.jobReadOnly = () => true;
  assert.match((await use('start', { brief: 'x' })).text, /read only/);
  assert.equal((await host.useApp({ record: { id: 'chat', creative: 'one' } }, { app: 'creatives', action: 'status' })).isError, true);
  assert.equal(drafts.length, 2);
});

test('an app that is off is not offered and answers so, without being loaded', async t => {
  assert.deepEqual(appTools()[0].inputSchema.properties.app.enum, ['creatives']);
  globalThis.useAppFeatures = {};
  t.after(() => { globalThis.useAppFeatures = { 'apps.creatives': true }; });
  assert.deepEqual(appTools(), []);
  const { host, chat } = setup(t);
  host.creativesManager = () => assert.fail('must not load');
  const result = await host.useApp(chat, { app: 'creatives', action: 'status' });
  assert.equal(result.isError, true);
  assert.match(result.text, /Creatives is turned off/);
});
