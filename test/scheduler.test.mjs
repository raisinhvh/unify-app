import { mock, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { createScheduler, KEEP_CHATS } from '../dist/scheduler/manager.mjs';
import { draftProblem, nextRun } from '../dist/scheduler/schedule.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = new Date(2027, 0, 4, 9, 0).getTime(); // A Monday.
const flush = async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setImmediate(resolve)); };

const draft = (changes = {}) => ({
  name: 'Morning check', prompt: 'Look at the tests.', schedule: { kind: 'interval', every: 10, unit: 'minutes' },
  background: 'tray', access: 'ask', ...changes,
});

/** A scheduler on a fake clock, with chats that end when the test says so. */
function fixture(t) {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: START });
  const folder = mkdtempSync(join(tmpdir(), 'unify-scheduler-'));
  const state = { open: [], deleted: [], stopped: [], failed: [], pushes: [], keep: false, windowOpen: true, made: 0 };
  const runner = {
    async createChat() { state.made += 1; return `chat-${state.made}`; },
    run: chatId => new Promise((resolve, reject) => state.open.push({ chatId, resolve, reject })),
    stop: chatId => state.stopped.push(chatId),
    async deleteChat(chatId) { state.deleted.push(chatId); return true; },
    failed: (_task, note) => state.failed.push(note),
    isWindowOpen: () => state.windowOpen,
  };
  const file = join(folder, 'tasks.json');
  const create = (catchUp = true) => {
    const scheduler = createScheduler({ file, runner, push: message => state.pushes.push(message), keepRunning: value => { state.keep = value; }, log() {} });
    scheduler.start({ catchUp });
    return scheduler;
  };
  t.after(() => { mock.timers.reset(); rmSync(folder, { recursive: true, force: true }); });
  const tick = async ms => { for (let left = ms; left > 0; left -= MINUTE) { mock.timers.tick(Math.min(left, MINUTE)); await flush(); } };
  const tasks = scheduler => scheduler.request({ type: 'schedulerOpen' }).tasks;
  return { state, runner, folder, file, create, tick, tasks };
}

test('next run: once, intervals from their anchor, and weekdays', () => {
  assert.equal(nextRun({ kind: 'once', at: START + 1 }, START, START), START + 1);
  assert.equal(nextRun({ kind: 'once', at: START }, START, START), undefined);
  const interval = { kind: 'interval', every: 2, unit: 'hours' };
  assert.equal(nextRun(interval, START, START), START + 2 * HOUR);
  assert.equal(nextRun(interval, START + 5 * HOUR, START), START + 6 * HOUR);
  const weekly = (days, time) => nextRun({ kind: 'weekly', days, time }, START, START);
  assert.equal(weekly([1], '09:30'), START + 30 * MINUTE);
  assert.equal(new Date(weekly([1], '09:00')).getDate(), 11, 'the same minute counts for next week');
  assert.equal(new Date(weekly([0, 3], '08:00')).getDate(), 6);
});

test('a daily time stays the same clock time over a year, whatever the clocks do', () => {
  let at = START;
  for (let day = 0; day < 365; day += 1) {
    at = nextRun({ kind: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], time: '18:45' }, at, START);
    assert.equal(`${new Date(at).getHours()}:${new Date(at).getMinutes()}`, '18:45');
  }
  assert.equal(new Date(at).getFullYear(), 2028);
});

test('drafts that cannot run are refused in plain words', () => {
  assert.equal(draftProblem(draft()), undefined);
  assert.match(draftProblem(draft({ name: ' ' })), /name/);
  assert.match(draftProblem(draft({ schedule: { kind: 'interval', every: 1, unit: 'minutes' } })), /5 minutes/);
  assert.match(draftProblem(draft({ schedule: { kind: 'weekly', days: [], time: '09:00' } })), /day/);
  assert.match(draftProblem(draft({ schedule: { kind: 'weekly', days: [1], time: '24:00' } })), /time/);
});

test('a task runs when it is due, and its reply is kept as one line', async t => {
  const { state, create, tick, tasks } = fixture(t);
  const scheduler = create();
  scheduler.request({ type: 'schedulerSave', draft: draft() });
  assert.equal(state.keep, true, 'the window may go to the tray');
  await tick(10 * MINUTE);
  assert.equal(state.open.length, 1);
  scheduler.setWaiting('chat-1', 'Run npm test?');
  assert.equal(tasks(scheduler)[0].runs[0].state, 'waiting');
  scheduler.setWaiting('chat-1', undefined);
  state.open[0].resolve({ state: 'done', note: 'All\n\ngreen.' });
  await flush();
  const [task] = tasks(scheduler);
  assert.equal(task.runs[0].state, 'done');
  assert.equal(task.runs[0].note, 'All green.');
  assert.equal(task.runs[0].late, undefined);
  assert.equal(task.nextRunAt, START + 20 * MINUTE);
  assert.equal('anchor' in task, false);
  scheduler.dispose('closed');
});

test('a run that is still going is never doubled, and the skips are one entry', async t => {
  const { state, create, tick, tasks } = fixture(t);
  const scheduler = create();
  const { id } = scheduler.request({ type: 'schedulerSave', draft: draft() });
  await tick(40 * MINUTE);
  assert.equal(state.open.length, 1);
  assert.deepEqual(tasks(scheduler)[0].runs.map(run => run.state), ['skipped', 'running']);
  assert.throws(() => scheduler.request({ type: 'schedulerRun', id }), /already running/);
  scheduler.request({ type: 'schedulerStop', id });
  assert.deepEqual(state.stopped, ['chat-1']);
  assert.equal(tasks(scheduler)[0].runs[1].state, 'stopped');
  scheduler.dispose('closed');
});

test('missed runs are caught up once after a restart', async t => {
  const { state, create, tick, tasks } = fixture(t);
  const first = create();
  first.request({ type: 'schedulerSave', draft: draft() });
  await tick(10 * MINUTE);
  first.dispose('Unify was closed during the run.');
  assert.equal(state.keep, false);
  mock.timers.setTime(START + 5 * HOUR + MINUTE);
  const second = create();
  assert.equal(tasks(second)[0].runs[0].state, 'stopped');
  assert.equal(state.open.length, 1, 'accounts get a moment to load');
  await tick(MINUTE);
  assert.equal(state.open.length, 2);
  assert.equal(tasks(second)[0].runs[0].late, true);
  assert.equal(tasks(second)[0].nextRunAt, START + 5 * HOUR + 10 * MINUTE);
  second.dispose('closed');
});

test('turning the app back on does not start what was missed', async t => {
  const { state, create, tick, tasks } = fixture(t);
  const first = create();
  first.request({ type: 'schedulerSave', draft: draft() });
  first.dispose('off');
  mock.timers.setTime(START + 2 * HOUR + MINUTE);
  const second = create(false);
  await tick(MINUTE);
  assert.equal(state.open.length, 0);
  assert.equal(tasks(second)[0].runs[0].state, 'skipped');
  second.dispose('closed');
});

test('a task for the open window waits until the window is back', async t => {
  const { state, create, tick } = fixture(t);
  const scheduler = create();
  scheduler.request({ type: 'schedulerSave', draft: draft({ background: 'open' }) });
  assert.equal(state.keep, false);
  state.windowOpen = false;
  await tick(HOUR);
  assert.equal(state.open.length, 0);
  state.windowOpen = true;
  scheduler.check();
  await flush();
  assert.equal(state.open.length, 1);
  scheduler.dispose('closed');
});

test('a one-time task runs once and then needs nothing more', async t => {
  const { state, create, tick, tasks } = fixture(t);
  const scheduler = create();
  assert.throws(() => scheduler.request({ type: 'schedulerSave', draft: draft({ schedule: { kind: 'once', at: START - 1 } }) }), /passed/);
  scheduler.request({ type: 'schedulerSave', draft: draft({ schedule: { kind: 'once', at: START + 3 * MINUTE } }) });
  await tick(3 * MINUTE);
  state.open[0].resolve({ state: 'done' });
  await flush();
  assert.equal(tasks(scheduler)[0].nextRunAt, undefined);
  assert.equal(state.keep, false);
  await tick(HOUR);
  assert.equal(state.open.length, 1);
  scheduler.dispose('closed');
});

test('a failed run says why', async t => {
  const { state, create, tasks } = fixture(t);
  const scheduler = create();
  const { id } = scheduler.request({ type: 'schedulerSave', draft: draft() });
  scheduler.request({ type: 'schedulerRun', id });
  await flush();
  state.open[0].reject(new Error('No account is connected.'));
  await flush();
  assert.equal(tasks(scheduler)[0].runs[0].state, 'failed');
  assert.deepEqual(state.failed, ['No account is connected.']);
  scheduler.dispose('closed');
});

test('a run stopped while its chat is being made leaves no chat and sends no prompt', async t => {
  const { state, runner, create } = fixture(t);
  let made;
  runner.createChat = () => new Promise(resolve => { made = resolve; });
  const scheduler = create();
  const { id } = scheduler.request({ type: 'schedulerSave', draft: draft() });
  scheduler.request({ type: 'schedulerRun', id });
  scheduler.request({ type: 'schedulerStop', id });
  made('late-chat');
  await flush();
  assert.deepEqual(state.deleted, ['late-chat']);
  assert.equal(state.open.length, 0);
  scheduler.dispose('closed');
});

test('a run started by hand is answered once its chat is known', async t => {
  const { runner, create, tasks } = fixture(t);
  let made;
  runner.createChat = () => new Promise(resolve => { made = resolve; });
  const scheduler = create();
  const { id } = scheduler.request({ type: 'schedulerSave', draft: draft() });
  let chatAtAnswer;
  void scheduler.request({ type: 'schedulerRun', id }).then(() => { chatAtAnswer = tasks(scheduler)[0].runs[0].chatId; });
  await flush();
  assert.equal(chatAtAnswer, undefined);
  made('new-chat');
  await flush();
  assert.equal(chatAtAnswer, 'new-chat');
  scheduler.dispose('closed');
});

test('only the newest runs keep their chats', async t => {
  const { state, create, tasks } = fixture(t);
  const scheduler = create();
  const { id } = scheduler.request({ type: 'schedulerSave', draft: draft() });
  for (let run = 0; run < KEEP_CHATS + 2; run += 1) {
    scheduler.request({ type: 'schedulerRun', id });
    await flush();
    state.open[run].resolve({ state: 'done' });
    await flush();
  }
  assert.deepEqual(state.deleted, ['chat-1', 'chat-2']);
  assert.equal(tasks(scheduler)[0].runs.filter(run => run.chatId).length, KEEP_CHATS);
  scheduler.dispose('closed');
});

test('a file that cannot be read is kept', t => {
  const { folder, file, create, tasks } = fixture(t);
  writeFileSync(file, '{ broken');
  const scheduler = create();
  assert.deepEqual(tasks(scheduler), []);
  scheduler.request({ type: 'schedulerSave', draft: draft() });
  const kept = readdirSync(folder).find(name => name.endsWith('.unreadable'));
  assert.equal(readFileSync(join(folder, kept), 'utf8'), '{ broken');
  scheduler.dispose('closed');
});

async function loadHost() {
  const bundle = await build({
    stdin: {
      contents: `
        export * as scheduler from './src/engine/host/scheduler';
        export * as approvals from './src/engine/host/approvals';
        export { setUnifyFeature, resetUnifySettingsCache } from './src/engine/unify/settings';`,
      resolveDir: process.cwd(), loader: 'ts',
    },
    bundle: true, loader: { '.sh': 'text', '.py': 'text' }, write: false, format: 'esm', platform: 'node', external: ['@deepseek-ai/dsh'],
    banner: { js: `import { createRequire as unifyRequire } from 'node:module'; const require = unifyRequire(${JSON.stringify(import.meta.url)});` },
    plugins: [{ name: 'scheduler-test', setup(builder) {
      builder.onResolve({ filter: /^vscode$/ }, () => ({ path: 'vscode', namespace: 'fake' }));
      builder.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ contents: `
        export const workspace = { isTrusted: true, getConfiguration: () => ({ get: (key, fallback) => fallback }) };
        export const window = {}, commands = { async executeCommand() {} }, env = {}, languages = {}, Uri = { file: fsPath => ({ fsPath }) };
        export const ConfigurationTarget = {}, StatusBarAlignment = {}, TextEditorRevealType = {};
        export class EventEmitter {} export class WorkspaceEdit {} export class Position {}
        export class Range {} export class Selection {} export class TabInputText {} export class RelativePattern {}
      ` }));
    } }],
  });
  const folder = mkdtempSync(join(tmpdir(), 'unify-scheduler-host-'));
  const path = join(folder, 'host.mjs');
  writeFileSync(path, bundle.outputFiles[0].text);
  return { ...await import(`file://${path.replaceAll('\\', '/')}`), folder };
}

/** Starts the Scheduler on a stand-in host and runs one task whose turn is `turn`. */
async function hostFixture(t, access, turn) {
  const engine = await loadHost();
  const before = process.env.UNIFY_HOME;
  process.env.UNIFY_HOME = join(engine.folder, 'home');
  mkdirSync(process.env.UNIFY_HOME);
  engine.resetUnifySettingsCache();
  engine.setUnifyFeature('apps.scheduler', true);
  const posts = [];
  const records = [];
  const host = {
    ...engine.approvals,
    chats: new Map(), transcripts: new Map(), promptStarts: new Map(), openChatIds: new Set(), childRuns: new Set(),
    pendingApprovals: new Map(), pendingQuestions: new Map(),
    approvalMode: 'ask', chatsLoaded: Promise.resolve(),
    output: { appendLine() {} }, sidebar: { postMessage: message => posts.push(message) },
    sessions: () => records, currentProject: () => undefined, jobReadOnly: () => false, notifyDesktop() {}, cancel() {},
    async newChat(_project, noFolder, { id }) {
      const record = { id, noFolder, name: 'New chat' };
      records.push(record);
      host.chats.set(id, { record, running: false, queue: [], background: new Map(), locks: new Map(), mirror: { cwd: engine.folder } });
    },
    async saveSession() {},
    async sendPrompt(_text, _a, _b, _c, _mode, { chatId }) {
      const chat = host.chats.get(chatId);
      chat.running = true;
      try { await turn(engine, host, chat); } finally { chat.running = false; }
      host.transcripts.set(chatId, [{ role: 'user', text: 'x' }, { role: 'assistant', text: 'Finished.' }]);
    },
  };
  const end = engine.scheduler.startScheduler(host);
  t.after(() => {
    end();
    if (before === undefined) delete process.env.UNIFY_HOME; else process.env.UNIFY_HOME = before;
    rmSync(engine.folder, { recursive: true, force: true });
  });
  await flush();
  const ask = async message => {
    await engine.scheduler.handleSchedulerRequest.call(host, { ...message, requestId: message.type });
    const reply = posts.findLast(post => post.type === 'schedulerReply');
    assert.equal(reply.ok, true, reply.message);
    return reply.data;
  };
  const { id } = await ask({ type: 'schedulerSave', draft: draft({ access }) });
  await ask({ type: 'schedulerRun', id });
  const run = async () => (await ask({ type: 'schedulerOpen' })).tasks[0].runs[0];
  const until = async check => {
    for (let look = 0; look < 100; look += 1) {
      const now = await run();
      if (check(now)) return now;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`the run stayed at ${JSON.stringify(await run())}`);
  };
  return { engine, host, until };
}

const wantsShell = (host, chat) =>
  host.decideApprovalInner(chat, { owner: 'parent' }, 'Bash: rm -rf build', { tool: 'Bash', input: { command: 'rm -rf build' } });

test('a scheduled run waits for an approval without a time limit', async t => {
  let allowed;
  const { host, until } = await hostFixture(t, 'ask', async (_engine, fake, chat) => { allowed = await wantsShell(fake, chat); });
  const waiting = await until(run => run.state === 'waiting');
  assert.match(waiting.note, /rm -rf build/);
  const [[id, pending]] = host.pendingApprovals;
  assert.equal(pending.timer, undefined);
  host.settleApproval(id, true);
  assert.equal((await until(run => run.state === 'done')).note, 'Finished.');
  assert.equal(allowed, true);
});

test('full access holds for the run alone and never stops to ask', async t => {
  let allowed;
  let question;
  let other;
  const { engine, host, until } = await hostFixture(t, 'full', async (loaded, fake, chat) => {
    allowed = await wantsShell(fake, chat);
    question = await fake.askNativeQuestions(chat, { questions: [{ question: 'Which?', options: ['A', 'B'] }] });
    other = loaded.scheduler.approvalModeOf(fake, { record: { id: 'another chat' } });
  });
  await until(run => run.state === 'done');
  assert.equal(allowed, true);
  assert.equal(typeof question, 'string');
  assert.equal(other, 'ask');
  const [chat] = host.chats.values();
  assert.equal(engine.scheduler.approvalModeOf(host, chat), 'ask', 'the chat is normal again after the run');
  assert.equal(host.pendingApprovals.size, 0);
});
