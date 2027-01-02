// Features turned off in Settings > Features: agents lose the tools, the calls and every mention.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

async function load() {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'ts',
      contents: `
        export { bridgeTools } from './src/engine/host/toolpacks';
        export { handleDelegateCall, dispatchChatTool } from './src/engine/host/subagents';
        export { agentInstructions } from './src/engine/host/instructions';
        export { interfaceInstructions } from './src/engine/host/interfaces';
        export { finishCheckTurn } from './src/engine/host/checks';
        export { startPrompt } from './src/engine/creatives/processes';
        export { skillsFor, hiddenSkills } from './src/engine/instructions/skillScopes';
        export { offFeatures } from './src/engine/unify/optionalFeatures';
        export { ENGINE_FEATURE_DEFAULTS, setUnifyFeature, resetUnifySettingsCache } from './src/engine/unify/settings';
      `,
    },
    bundle: true, loader: { '.sh': 'text', '.py': 'text' }, write: false, format: 'esm', platform: 'node',
    external: ['@deepseek-ai/dsh'],
    plugins: [{ name: 'fake-vscode', setup(builder) {
      builder.onResolve({ filter: /^vscode$/ }, () => ({ path: 'vscode', namespace: 'fake' }));
      builder.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ contents: `
        export const workspace = { isTrusted: true, getConfiguration: () => ({ get: (key, fallback) => fallback }) };
        export const window = {}, commands = {}, env = {}, languages = {}, Uri = { file: fsPath => ({ fsPath }) };
        export const ConfigurationTarget = {}, StatusBarAlignment = {}, TextEditorRevealType = {};
        export class EventEmitter {} export class WorkspaceEdit {} export class Position {}
        export class Range {} export class Selection {} export class TabInputText {} export class RelativePattern {}
      ` }));
    } }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
}

const engine = await load();

const toolsOf = {
  'features.todo': ['update_todo'],
  'features.interfaces': ['read_interfaces'],
  'features.tuning': ['add_tuning_panel', 'read_tuning_panel'],
  'features.checks': ['automatic_checks'],
  'features.workflows': ['run_workflow', 'cancel_workflow', 'wait_for_workflows'],
  'features.browser': ['browser'],
  'features.images': ['generate_image'],
  'features.sounds': ['generate_sound', 'list_sound_voices'],
};

function fixture(t) {
  const before = process.env.UNIFY_HOME;
  const home = mkdtempSync(join(tmpdir(), 'unify-features-'));
  process.env.UNIFY_HOME = home;
  engine.resetUnifySettingsCache();
  t.after(() => {
    if (before === undefined) delete process.env.UNIFY_HOME;
    else process.env.UNIFY_HOME = before;
    engine.resetUnifySettingsCache();
    rmSync(home, { recursive: true, force: true });
  });
  const chat = { ownerId: 'owner', record: { id: 'chat', toolpacks: [] }, mirror: { cwd: home, direct: true } };
  const host = {
    chats: new Map([['chat', chat]]),
    childRuns: new Set(),
    summariesOn: () => true,
    feature: () => true,
    oauthAccounts: { list: () => [{}] },
    toolpacks: { running: () => [] },
    projectRoot: () => ({ name: 'Project', uri: { fsPath: home } }),
    memorySettings: () => ({ enabled: false, global: false }),
    delegationProfiles: () => [],
    chatForOwner: () => chat,
    dispatchChatTool: engine.dispatchChatTool,
    withPendingParentMedia: (_chat, result) => result,
    packCall: () => undefined,
    updateTodo: () => ({ text: 'board updated' }),
  };
  const names = () => engine.bridgeTools.call(host, 'owner').map(tool => tool.name);
  const instructions = () => engine.agentInstructions.call(host, chat, true);
  return { home, chat, host, names, instructions };
}

test('everything is on by default', t => {
  const { names } = fixture(t);
  assert.equal(engine.offFeatures(), '');
  for (const [id, tools] of Object.entries(toolsOf)) {
    assert.equal(engine.ENGINE_FEATURE_DEFAULTS[id], true, id);
    for (const tool of tools) assert.ok(names().includes(tool), tool);
  }
});

test('turning a feature off takes exactly its tools away, and turning it on brings them back', t => {
  const { names } = fixture(t);
  const all = names();
  for (const [id, tools] of Object.entries(toolsOf)) {
    engine.setUnifyFeature(id, false);
    assert.equal(engine.offFeatures(), id);
    assert.deepEqual(names(), all.filter(name => !tools.includes(name)), id);
    engine.setUnifyFeature(id, true);
  }
  assert.deepEqual(names(), all);
});

test('a session that still knows a tool is refused, main agent and subagent alike', async t => {
  const { host, chat } = fixture(t);
  const call = (owner, tool) => engine.handleDelegateCall.call(host, owner, tool, {});
  assert.equal((await call('owner', 'update_todo')).text, 'board updated');
  engine.setUnifyFeature('features.todo', false);
  engine.setUnifyFeature('features.workflows', false);
  const refused = await call('owner', 'update_todo');
  assert.ok(refused.isError);
  assert.match(refused.text, /turned update_todo off/);
  host.childRuns.add({ owner: 'child', parent: chat });
  assert.match((await call('child', 'run_workflow')).text, /turned run_workflow off/);
});

test('instructions stop mentioning what is off', t => {
  const { instructions, home } = fixture(t);
  assert.match(instructions(), /update_todo/);
  assert.match(instructions(), /automatic_checks/);
  assert.match(instructions(), /read_interfaces/);
  assert.match(instructions(), /add_tuning_panel/);

  engine.setUnifyFeature('features.tuning', false);
  assert.doesNotMatch(instructions(), /tuning/i);
  assert.match(instructions(), /read_interfaces/);

  for (const id of Object.keys(toolsOf)) engine.setUnifyFeature(id, false);
  assert.equal(engine.interfaceInstructions(home), '');
  assert.doesNotMatch(instructions(), /to-do|automatic check|interfaces|tuning|workflow|generate_image|generate_sound/i);
});

test('the tuning tool no longer points at interfaces when those are off', t => {
  const { host } = fixture(t);
  const text = () => engine.bridgeTools.call(host, 'owner').find(tool => tool.name === 'add_tuning_panel').description;
  assert.match(text(), /\.unify\/interfaces/);
  engine.setUnifyFeature('features.interfaces', false);
  assert.doesNotMatch(text(), /interfaces/);
});

test('no check runs at the end of a turn while checks are off', async t => {
  const { host, chat } = fixture(t);
  engine.setUnifyFeature('features.checks', false);
  chat.mirror.turnChanges = () => { throw new Error('looked at the changes'); };
  host.output = { appendLine: text => assert.fail(text) };
  assert.equal(await engine.finishCheckTurn.call(host, chat, { completed: true, continueTask: false }), undefined);
});

test('a creative is only told about what is on', t => {
  fixture(t);
  const prompt = kind => engine.startPrompt({ kind, brief: 'A barn', format: { label: 'Wide', width: 16, height: 9, fps: 30 } }, undefined, []);
  assert.match(prompt('video'), /fits: generate_image, generate_sound, toolpacks, workflows, your own scripts\./);
  assert.match(prompt('thumbnail'), /fits: generate_image, toolpacks, workflows, your own scripts\./);
  for (const id of ['features.images', 'features.sounds', 'features.workflows']) engine.setUnifyFeature(id, false);
  assert.match(prompt('video'), /fits: toolpacks, your own scripts\./);
});

test('the skill for writing workflows goes with workflows', t => {
  const { home } = fixture(t);
  const roots = { agentsHome: join(home, 'agents'), builtinRoot: join(home, 'builtin') };
  mkdirSync(join(roots.builtinRoot, 'unify-workflows'), { recursive: true });
  writeFileSync(join(roots.builtinRoot, 'unify-workflows', 'SKILL.md'), '---\nname: unify-workflows\ndescription: Write workflows\n---\n');
  const main = { kind: 'main' };
  assert.deepEqual(engine.skillsFor(main, roots).map(skill => skill.folder), ['unify-workflows']);
  engine.setUnifyFeature('features.workflows', false);
  assert.deepEqual(engine.skillsFor(main, roots), []);
  assert.deepEqual(engine.hiddenSkills(main, roots), ['unify-workflows']);
});
