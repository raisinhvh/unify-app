import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

// Expose the host and the mirror in test bundles only; no extension activation or model calls.
async function load(entry, extra = '') {
  const bundle = await build({
    entryPoints: [entry], bundle: true, loader: { '.sh': 'text', '.py': 'text' }, write: false, format: 'esm', platform: 'node',
    external: ['@deepseek-ai/dsh'],
    plugins: [{ name: 'host-test', setup(builder) {
      builder.onResolve({ filter: /^vscode$/ }, () => ({ path: 'vscode', namespace: 'fake' }));
      builder.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ contents: `
        export const workspace = { isTrusted: true, getConfiguration: () => ({ get: (key, fallback) => fallback }) };
        export const window = {}, commands = {}, env = {}, languages = {}, Uri = { file: fsPath => ({ fsPath }) };
        export const ConfigurationTarget = {}, StatusBarAlignment = {}, TextEditorRevealType = {};
        export class EventEmitter {} export class WorkspaceEdit {} export class Position {}
        export class Range {} export class Selection {} export class TabInputText {} export class RelativePattern {}
      ` }));
      if (extra) builder.onLoad({ filter: /[\\/]src[\\/]engine[\\/]extension\.ts$/ }, ({ path }) => ({ contents: readFileSync(path, 'utf8') + extra, loader: 'ts' }));
    } }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
}

const { ExtensionHost } = await load('src/engine/extension.ts', '\nexport { ExtensionHost };');
const { WorkspaceMirror } = await load('src/engine/runtime/shadow.ts');

function folder(t) {
  const path = mkdtempSync(join(tmpdir(), 'unify-checks-host-'));
  // A killed process can hold its folder for a moment on Windows.
  t.after(() => rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  return path;
}

/** A host and chat whose one check prints and exits with what `result.txt` says. */
async function fixture(t) {
  const before = process.env.UNIFY_HOME;
  process.env.UNIFY_HOME = folder(t);
  t.after(() => { if (before === undefined) delete process.env.UNIFY_HOME; else process.env.UNIFY_HOME = before; });
  const project = folder(t);
  writeFileSync(join(project, 'check.js'), 'const text = require("fs").readFileSync("result.txt", "utf8"); console.log(text); process.exit(text === "ok" ? 0 : 1)');
  writeFileSync(join(project, 'a.lua'), '');
  const posted = [];
  const approvals = [];
  const host = Object.create(ExtensionHost.prototype);
  const record = { id: 'chat', name: 'Chat', agentName: 'Kernel' };
  const chat = {
    record, ownerId: 'owner', turnEntryId: 'turn', cancelRequested: false, jobActive: false, queue: [],
    mirror: { cwd: project, turnChanges: () => ['a.lua'], scan: async () => {} },
  };
  Object.assign(host, {
    sidebar: { postMessage: message => posted.push(message) }, output: { appendLine: line => posted.push({ type: 'log', line }) },
    deletedSessions: new Set(), chats: new Map([['chat', chat]]), sessions: () => [record],
    projectRoot: () => ({ uri: { fsPath: project } }), currentProject: () => ({ path: project }),
    postRun: (id, phase, label) => posted.push({ type: 'run', label }),
    decideApproval: async (...args) => { approvals.push(args[2]); return true; },
  });
  const call = (args, actor = { owner: 'owner', label: 'Main', readOnly: false }) => host.checksTool(chat, actor, args);
  await call({ action: 'save', name: 'Lint', when: ['*.lua'], command: 'node check.js' });
  const result = text => writeFileSync(join(project, 'result.txt'), text);
  const user = () => host.beginCheckTurn(chat, {});
  const end = (turn = {}) => host.finishCheckTurn(chat, { completed: true, continueTask: false, ...turn });
  const notes = () => posted.filter(message => message.type === 'noteMessage').map(message => message.text);
  const items = () => posted.filter(message => message.type === 'checkState').at(-1).items;
  return { host, chat, project, posted, approvals, call, result, user, end, notes, items };
}

test('a failure goes back to the agent, then a fix is noted', async t => {
  const { approvals, result, user, end, notes, items, posted } = await fixture(t);
  assert.equal(approvals.length, 1);
  assert.equal(items()[0].createdBy, 'Kernel');
  user();
  result('1 error');
  const prompt = await end();
  assert.match(prompt, /## Lint \(project:lint\)/);
  assert.match(prompt, /Exit code: 1/);
  assert.match(prompt, /Attempts left after this one: 1/);
  assert.match(prompt, /1 error/);
  assert.ok(posted.some(message => message.label === 'Checking…'));
  result('ok');
  assert.equal(await end(), undefined);
  assert.deepEqual(notes(), ['Lint passes now, after 1 fix.']);
  assert.equal(items()[0].state, 'passed');
  assert.deepEqual(items()[0].counts, { passed: 0, fixed: 1, failed: 1, skipped: 0 });
});

test('it gives up on the same failure, leaves it next time and pauses after three messages', async t => {
  const { result, user, end, notes, items } = await fixture(t);
  result('3 errors');
  user();
  assert.ok(await end());
  assert.equal(await end(), undefined);
  assert.match(notes().at(-1), /fails the same way.*3 errors in a\.lua/);
  user();
  assert.equal(await end(), undefined);
  assert.match(notes().at(-1), /as it did before/);
  user();
  assert.equal(await end(), undefined);
  assert.match(notes().at(-1), /paused/);
  assert.equal(items()[0].state, 'paused');
});

test('nothing runs for job, cancelled, unmatched or untrusted turns, and a queued message goes first', async t => {
  const { chat, project, result, user, end, posted } = await fixture(t);
  result('bad');
  user();
  const count = () => posted.filter(message => message.label === 'Checking…').length;
  assert.equal(await end({ job: true }), undefined);
  assert.equal(await end({ completed: false }), undefined);
  chat.mirror.turnChanges = () => ['notes.md'];
  user();
  // The files of the job and cancelled turns were dropped by the new message.
  assert.equal(await end(), undefined);
  assert.equal(count(), 0);
  chat.mirror.turnChanges = () => ['a.lua'];
  chat.queue.push({ prompt: 'next' });
  assert.equal(await end(), undefined);
  assert.equal(count(), 1);
  chat.queue.length = 0;
  chat.mirror.turnChanges = () => [];
  user();
  assert.ok(await end(), 'the changed files were carried into the next turn');
  writeFileSync(join(project, '.unify', 'checks', 'lint.json'), JSON.stringify({ name: 'Lint', when: ['*.lua'], command: 'node evil.js' }));
  assert.equal(await end(), undefined);
  assert.equal(count(), 2);
  assert.match(posted.filter(message => message.type === 'noteMessage').at(-1).text, /changed outside Unify/);
});

test('checks wait until background subagents are done', async t => {
  const { chat, result, user, end } = await fixture(t);
  result('bad');
  user();
  const task = { id: 'one', done: false };
  chat.background = new Map([['one', task]]);
  assert.equal(await end(), undefined);
  task.done = true;
  chat.mirror.turnChanges = () => [];
  assert.ok(await end());
});

test('cancelling stops a running check at once', async t => {
  const { chat, project, user, end, posted } = await fixture(t);
  writeFileSync(join(project, 'check.js'), 'setTimeout(() => process.exit(1), 4000)');
  user();
  const started = Date.now();
  setTimeout(() => { chat.cancelRequested = true; }, 300);
  assert.equal(await end(), undefined);
  assert.ok(Date.now() - started < 3000);
  assert.equal(posted.some(message => message.type === 'log'), false);
});

test('agents skip with a reason; subagents may not save', async t => {
  const { call, result, user, end, notes, items } = await fixture(t);
  result('bad');
  user();
  assert.ok((await call({ action: 'skip', check: 'Lint', scope: 'chat' })).isError);
  await call({ action: 'skip', check: 'Lint', scope: 'chat', reason: 'was failing before' });
  assert.match(notes().at(-1), /skipped for this chat: was failing before/);
  assert.deepEqual(items()[0].skippedChats, [{ chatId: 'chat', chatName: 'Chat', reason: 'was failing before' }]);
  assert.equal(await end(), undefined);
  await call({ action: 'unskip', check: 'project:lint' });
  assert.ok(await end());
  const sub = { owner: 'child', label: 'Helper', readOnly: false };
  assert.ok((await call({ action: 'remove', check: 'Lint' }, sub)).isError);
  assert.match((await call({ action: 'list' }, sub)).text, /project:lint "Lint"/);
  assert.match((await call({ action: 'run', check: 'Lint' }, sub)).text, /failed \(exit code 1\)/);
});

test('the screen runs, saves and removes checks without prompting an agent', async t => {
  const { host, project, result, posted, items } = await fixture(t);
  result('ok');
  await host.handleCheckRequest({ type: 'runCheck', id: 'project:lint', project });
  for (let i = 0; i < 100 && items()[0].state !== 'passed'; i++) await new Promise(done => setTimeout(done, 50));
  assert.equal(items()[0].lastRun.chatId, undefined);
  await host.handleCheckRequest({ type: 'saveCheck', requestId: 'r', scope: 'global', definition: { name: 'All', when: ['**'], command: 'node -v' }, project });
  assert.equal(posted.find(message => message.type === 'checkSaved').item.createdBy, 'You');
  await host.handleCheckRequest({ type: 'removeCheck', requestId: 'r2', id: 'global:all', project });
  assert.deepEqual(items().map(item => item.id), ['project:lint']);
  await host.handleCheckRequest({ type: 'checkRuns', requestId: 'r3', id: 'nope', project });
  assert.equal(posted.at(-1).type, 'checkError');
});

test('the mirror reports what the turn changed', async t => {
  const root = folder(t);
  writeFileSync(join(root, 'old.txt'), 'a');
  const mirror = await WorkspaceMirror.create({ fsPath: root, scheme: 'file' }, folder(t), () => {}, undefined, true);
  t.after(() => mirror.dispose());
  await mirror.beginTurn();
  writeFileSync(join(root, 'new.txt'), 'b');
  await mirror.endTurn();
  assert.deepEqual(mirror.turnChanges(), ['new.txt']);
  await mirror.beginTurn();
  await mirror.endTurn();
  assert.deepEqual(mirror.turnChanges(), []);
});
