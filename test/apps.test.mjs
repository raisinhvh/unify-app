import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

// The host with a stand-in manager, so a test can tell whether the real one would have been loaded.
const fakes = {
  manager: `export function createCreatives() {
    const calls = [];
    const manager = {
      calls,
      ownsChat: () => true,
      async request(message) {
        calls.push(message.type + (message.id ? ' ' + message.id : ''));
        return { creatives: [{ id: 'busy', status: 'working' }, { id: 'done', status: 'ready' }] };
      },
      async callTool() { return { text: 'ran' }; },
      async dispose() { calls.push('dispose'); },
      setTurn() {}, setWaiting() {}, chatDeleted() {}, refreshStyles() {},
    };
    globalThis.unifyAppsManagers.push(manager);
    return manager;
  }`,
  blender: 'export const createBlenderLauncher = () => ({});',
  videoTools: 'export const createVideoTools = () => ({});',
};

async function load() {
  const bundle = await build({
    entryPoints: ['src/engine/extension.ts'], bundle: true, loader: { '.sh': 'text', '.py': 'text' }, write: false, format: 'esm', platform: 'node',
    external: ['@deepseek-ai/dsh'],
    plugins: [{ name: 'apps-test', setup(builder) {
      builder.onResolve({ filter: /^vscode$/ }, () => ({ path: 'vscode', namespace: 'fake' }));
      builder.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ contents: `
        export const workspace = { isTrusted: true, getConfiguration: () => ({ get: (key, fallback) => fallback }) };
        export const window = {}, commands = {}, env = {}, languages = {}, Uri = { file: fsPath => ({ fsPath }) };
        export const ConfigurationTarget = {}, StatusBarAlignment = {}, TextEditorRevealType = {};
        export class EventEmitter {} export class WorkspaceEdit {} export class Position {}
        export class Range {} export class Selection {} export class TabInputText {} export class RelativePattern {}
      ` }));
      builder.onLoad({ filter: /[\\/]creatives[\\/](manager|blender|videoTools)\.ts$/ }, ({ path }) => (
        { contents: fakes[/(\w+)\.ts$/.exec(path)[1]], loader: 'js' }));
      builder.onLoad({ filter: /[\\/]src[\\/]engine[\\/]extension\.ts$/ }, ({ path }) => ({ loader: 'ts', contents: `${readFileSync(path, 'utf8')}
        export * as apps from './host/creatives';
        export { activeStylesFolder } from './creatives/stylesFolder';
        export { getUnifyFeature, setUnifyFeature, resetUnifySettingsCache } from './unify/settings';
      ` }));
    } }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
}

const engine = await load();
const { apps } = engine;

function fixture(t) {
  const before = process.env.UNIFY_HOME;
  const home = mkdtempSync(join(tmpdir(), 'unify-apps-'));
  process.env.UNIFY_HOME = home;
  engine.resetUnifySettingsCache();
  globalThis.unifyAppsManagers = [];
  const chat = (creative, running) => ({ record: { name: 'Chat', creative }, running, queue: [] });
  const cancelled = [];
  const host = {
    chats: new Map([['normal', chat(undefined, true)], ['made', chat({ id: 'busy' }, true)], ['idle', chat({ id: 'done' }, false)]]),
    output: { appendLine() {} },
    context: { extensionPath: home },
    approvalMode: 'full',
    sessions: () => [],
    cancel: (_stop, chatId) => cancelled.push(chatId),
  };
  host.creativesManager = apps.creativesManager;
  const unwatch = apps.watchCreativesApp(host);
  t.after(async () => {
    unwatch();
    await apps.disposeCreatives(host);
    if (before === undefined) delete process.env.UNIFY_HOME; else process.env.UNIFY_HOME = before;
    rmSync(home, { recursive: true, force: true });
  });
  return { host, home, cancelled, managers: globalThis.unifyAppsManagers };
}

test('an app is off until it is enabled', t => {
  fixture(t);
  assert.equal(engine.getUnifyFeature('apps.creatives'), false);
});

test('while Creatives is off nothing of it loads', async t => {
  const { host, home, managers } = fixture(t);
  apps.prepareStylesFolder(host);
  assert.equal(engine.activeStylesFolder(), undefined);
  assert.equal(existsSync(join(home, 'creatives')), false);
  await assert.rejects(host.creativesManager(), { message: apps.CREATIVES_OFF });
  const result = await apps.creativeTool.call(host, host.chats.get('made'), 'creative_render', {});
  assert.deepEqual(result, { text: apps.CREATIVES_OFF, isError: true });
  apps.noteCreativeTurn(host, 'normal', false);
  apps.noteCreativeTurn(host, 'idle', false);
  apps.noteCreativeDeleted(host, 'made');
  assert.equal(managers.length, 0);
});

test('Creatives can be turned on, off and on again', async t => {
  const { host, home, cancelled, managers } = fixture(t);
  engine.setUnifyFeature('apps.creatives', true);
  assert.equal(engine.activeStylesFolder(), join(home, 'creatives', 'styles'));
  assert.ok(existsSync(engine.activeStylesFolder()));
  const first = await host.creativesManager();

  engine.setUnifyFeature('apps.creatives', false);
  assert.equal(engine.activeStylesFolder(), undefined);
  assert.deepEqual(cancelled, ['made']);
  assert.ok(host.chats.get('made').record.creative, 'the hidden chat stays a creative');
  await apps.disposeCreatives(host);
  assert.deepEqual(first.calls, ['creativesOpen', 'creativePause busy', 'dispose']);

  engine.setUnifyFeature('apps.creatives', true);
  assert.ok(engine.activeStylesFolder());
  assert.notEqual(await host.creativesManager(), first);
  assert.equal(managers.length, 2);
});
