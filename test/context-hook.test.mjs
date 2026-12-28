import { test, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { handleContextHook } from '../dist/runtime/contextHookLogic.mjs';
import { originalCommandInput, shortenLongCommand } from '../dist/runtime/longCommands.mjs';
import { checkRead, shellWholeFileReads, spillOutput } from '../dist/runtime/contextGuards.mjs';

const root = mkdtempSync(resolve('test/.tmp/context-hook-'));
const previous = process.env.UNIFY_HOME;
process.env.UNIFY_HOME = root;
const big = join(root, 'big.txt');
const small = join(root, 'small.txt');
writeFileSync(big, Array.from({ length: 2000 }, (_, i) => `line ${i}`).join('\n'));
writeFileSync(small, 'hello');
after(() => {
  if (previous === undefined) delete process.env.UNIFY_HOME;
  else process.env.UNIFY_HOME = previous;
  rmSync(root, { recursive: true, force: true });
});

const pre = (tool, tool_input) => ({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input, cwd: root });
const post = (tool_response) => ({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_response, cwd: root });
const huge = Array.from({ length: 800 }, (_, i) => `line ${i}`).join('\n');

test('read guard refuses whole big files and allows small and ranged files', () => {
  assert.equal(checkRead(big, { ranged: false }).block, true);
  assert.equal(checkRead(small, { ranged: false }).block, false);
  assert.equal(checkRead(big, { ranged: true }).block, false);
  assert.match(handleContextHook('claude', pre('Read', { file_path: big })).hookSpecificOutput.permissionDecisionReason, /Read guard/);
  assert.equal(handleContextHook('claude', pre('Read', { file_path: big, offset: 1 })), undefined);
  assert.equal(handleContextHook('claude', pre('Read', { file_path: small })), undefined);
});

test('shell whole-file reads use hook cwd on both routes', () => {
  assert.deepEqual(shellWholeFileReads('cat big.txt'), ['big.txt']);
  assert.deepEqual(shellWholeFileReads('Get-Content -Head 10 big.txt'), []);
  for (const route of ['claude', 'codex']) {
    assert.equal(handleContextHook(route, pre('Bash', { command: 'cat big.txt' })).hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(handleContextHook(route, pre('Bash', { command: ['cat', 'big.txt'] })).hookSpecificOutput.permissionDecision, 'deny');
  }
});

test('spill preserves original text and replaces Bash output in each route', () => {
  const spill = spillOutput(huge, 'test');
  assert.equal(spill.spilled, true);
  assert.equal(readFileSync(spill.path, 'utf8'), huge);
  const claude = handleContextHook('claude', post({ stdout: huge, stderr: '', interrupted: false, isImage: false }));
  assert.match(claude.hookSpecificOutput.updatedToolOutput.stdout, /Output spill/);
  assert.equal(claude.hookSpecificOutput.updatedToolOutput.interrupted, false);
  const codex = handleContextHook('codex', post({ output: huge }));
  assert.equal(codex.decision, 'block');
  assert.match(codex.reason, /Output spill/);
});

test('unrelated, small and malformed calls make no decision', () => {
  assert.equal(handleContextHook('claude', pre('Glob', { pattern: '*' })), undefined);
  assert.equal(handleContextHook('claude', post({ stdout: 'ok', stderr: '' })), undefined);
  assert.equal(handleContextHook('codex', post('ok')), undefined);
  assert.equal(handleContextHook('claude', null), undefined);
});

test('a long Bash command runs from a file and approvals get the original back', () => {
  const command = [`cat > "out.txt" <<'E'`, ...Array(900).fill("it's $HOME"), 'E', ''].join('\n');
  const short = shortenLongCommand(command, undefined, 'win32');
  assert.match(short, /^\. '.*long-command-.*\.sh'$/);
  assert.deepEqual(originalCommandInput({ command: short, timeout: 5 }), { command, timeout: 5 });
  assert.equal(shortenLongCommand('echo ok', undefined, 'win32'), undefined);
  assert.equal(shortenLongCommand(command, undefined, 'linux'), undefined);
  const other = { command: ". 'C:/elsewhere/long-command-1.sh'" };
  assert.equal(originalCommandInput(other), other);
  if (process.platform !== 'win32') return;
  const hook = handleContextHook('claude', pre('Bash', { command, description: 'write' })).hookSpecificOutput;
  assert.equal(hook.updatedInput.description, 'write');
  assert.equal(hook.permissionDecision, undefined);
  assert.equal(originalCommandInput(hook.updatedInput).command, command);
  assert.equal(handleContextHook('codex', pre('Bash', { command })), undefined);
  assert.equal(handleContextHook('claude', pre('PowerShell', { command })), undefined);
});
