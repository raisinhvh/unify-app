import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { build } from 'esbuild';

// Which calls of a Claude Code message really run, and which shell processes belong to them.
const bundle = await build({
  stdin: {
    contents: "export * from './toolQueue.ts'; export * from './claudeShells.ts'; export { StuckCommandTracker } from './stuckCommands.ts';",
    resolveDir: 'src/engine/runtime',
    loader: 'ts',
  },
  bundle: true, loader: { '.sh': 'text', '.py': 'text' }, write: false, format: 'esm', platform: 'node',
});
const { ClaudeShells, HELD_AFTER_MS, PATIENT_IDLE_MS, StuckCommandTracker, ToolQueue } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

test('a command waits for the calls before it in the same message only', () => {
  const queue = new ToolQueue();
  queue.add('a', 'Bash', 'm1');
  queue.add('b', 'Bash', 'm1');
  queue.add('c', 'PowerShell', 'm1');
  queue.add('d', 'Bash', 'm2');
  assert.deepEqual([...queue.held()], [['b', 'Bash'], ['c', 'Bash']]);
  assert.equal(queue.blocker('d'), undefined);
  queue.finish('a');
  assert.deepEqual([...queue.held()], [['c', 'Bash']]);
  queue.clear();
  assert.equal(queue.held().size, 0);
});

test('read-only calls run side by side, but a command before or after them is held', () => {
  const queue = new ToolQueue();
  queue.add('a', 'Read', 'm1');
  queue.add('b', 'mcp__unify__generate_image', 'm1');
  queue.add('c', 'Grep', 'm1');
  assert.equal(queue.held().size, 0);
  queue.add('d', 'Bash', 'm1');
  queue.add('e', 'Read', 'm1');
  assert.deepEqual([...queue.held()], [['d', 'Read'], ['e', 'Bash']]);
});

test('a wait gives way only to calls that nothing else holds', () => {
  let now = 0;
  const queue = new ToolQueue(() => now);
  queue.add('wait', 'mcp__unify__wait_for_subagents', 'm1');
  now = HELD_AFTER_MS;
  assert.equal(queue.waitHoldsCalls(), false, 'a wait alone holds nothing');
  queue.add('read', 'Read', 'm1');
  queue.add('shell', 'Bash', 'm1');
  assert.equal(queue.waitHoldsCalls(), false, 'not before the call was held for a moment');
  now += HELD_AFTER_MS;
  assert.equal(queue.waitHoldsCalls(), false, 'the read still runs, so returning would not help yet');
  queue.finish('read');
  assert.equal(queue.waitHoldsCalls(), true);
});

const SHELL = { pid: 10, ppid: 1, command: 'bash.exe -c "source /home/.claude/shell-snapshots/snapshot-bash-1.sh && eval \'npm test\'"', cpuMs: 0, ioBytes: 0, startedAt: 1_050 };
const CHILD = { pid: 11, ppid: 10, command: 'node test.js', cpuMs: 5, ioBytes: 10, startedAt: 1_060 };

test('only foreground command shells directly below Claude Code are watched', () => {
  let now = 1_000;
  const shells = new ClaudeShells(() => now);
  const other = { ...SHELL, pid: 20, command: 'node mcp-server.js' };
  const nested = { ...SHELL, pid: 30, ppid: 11 };
  assert.deepEqual(shells.shells([SHELL], 1), [], 'a shell no call started is left alone');
  shells.started('a', 'Bash', { command: 'npm test' });
  assert.equal(shells.running(), true);
  assert.deepEqual(shells.shells([SHELL, CHILD, other, nested], 1).map(item => item.pid), [10]);
  assert.equal(shells.callOf(SHELL).command, 'npm test');
  now = 120_000;
  shells.finished('a');
  assert.equal(shells.running(), false);
  assert.deepEqual(shells.shells([SHELL], 1).length, 1, 'still watched after Claude Code moved it to the background');
});

test('dev servers and shells of unclear origin are never watched', () => {
  const background = new ClaudeShells(() => 1_000);
  background.started('a', 'Bash', { command: 'npm run dev', run_in_background: true });
  assert.equal(background.running(), false);
  assert.deepEqual(background.shells([SHELL], 1), []);
  background.started('b', 'Bash', { command: 'npm test' });
  assert.deepEqual(background.shells([SHELL], 1), [], 'could be either call');
  const unknown = new ClaudeShells(() => 1_000);
  unknown.started('a', 'Bash', { command: 'npm test' });
  assert.deepEqual(unknown.shells([{ ...SHELL, startedAt: undefined }], 1), []);
});

test('commands that wait on purpose or have a long timeout get more idle time', () => {
  const patient = input => {
    const shells = new ClaudeShells(() => 1_000);
    shells.started('a', 'Bash', input);
    return shells.callOf(SHELL).patient;
  };
  assert.equal(patient({ command: 'npm test' }), false);
  assert.equal(patient({ command: 'sleep 90 && ls' }), true);
  assert.equal(patient({ command: 'Start-Sleep 90' }), true);
  assert.equal(patient({ command: 'npm test', timeout: 600_000 }), true);

  const rules = { find: samples => samples.filter(item => item.pid === 10), label: () => 'npm test', idleMs: (_runner, idle) => Math.max(idle, PATIENT_IDLE_MS) };
  const tracker = new StuckCommandTracker(rules);
  const samples = [SHELL, CHILD];
  tracker.update(samples, 1, 60_000, 0);
  assert.deepEqual(tracker.update(samples, 1, 60_000, 60_000), []);
  for (let at = 120_000; at < PATIENT_IDLE_MS; at += 60_000) assert.deepEqual(tracker.update(samples, 1, 60_000, at), []);
  const stuck = tracker.update(samples, 1, 60_000, PATIENT_IDLE_MS);
  assert.equal(stuck.length, 1);
  assert.equal(stuck[0].command, 'npm test');
});
