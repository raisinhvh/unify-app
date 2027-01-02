import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCommands, matchFiles, placeholderQuoted, quoteName } from '../dist/checks/match.mjs';
import { afterPass, decideFailure, failureSignature, freshAttempts } from '../dist/checks/policy.mjs';
import { runCheck } from '../dist/checks/run.mjs';
import {
  appendRun, checkMemory, findCheck, listChecks, readRuns, removeCheck, trustCheck, trustOf, updateMemory, validateDefinition, writeCheck,
} from '../dist/checks/store.mjs';

function folder(t) {
  const path = mkdtempSync(join(tmpdir(), 'unify-checks-'));
  // A killed process can hold its folder for a moment on Windows.
  t.after(() => rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  return path;
}

function home(t) {
  const path = folder(t);
  const before = process.env.UNIFY_HOME;
  process.env.UNIFY_HOME = path;
  t.after(() => { if (before === undefined) delete process.env.UNIFY_HOME; else process.env.UNIFY_HOME = before; });
  return path;
}

const definition = { name: 'Selene lint', when: ['src/**/*.luau'], command: 'selene {files}' };

test('writing through Unify trusts a check until the file changes elsewhere', t => {
  home(t);
  const project = folder(t);
  const saved = writeCheck({ scope: 'project', project, definition, createdBy: 'Kernel' });
  assert.equal(saved.id, 'project:selene-lint');
  assert.equal(trustOf(saved).createdBy, 'Kernel');

  writeFileSync(saved.path, JSON.stringify({ ...definition, command: 'evil', custom: 1 }));
  const changed = findCheck(project, 'Selene lint');
  assert.equal(trustOf(changed), undefined);
  trustCheck(changed.path);
  assert.ok(trustOf(findCheck(project, changed.id)));

  const rewritten = writeCheck({ scope: 'project', project, id: changed.id, definition, createdBy: 'You' });
  assert.equal(rewritten.id, 'project:selene-lint');
  assert.equal(JSON.parse(readFileSync(rewritten.path, 'utf8')).custom, 1);

  const moved = writeCheck({ scope: 'global', project, id: rewritten.id, definition, createdBy: 'You' });
  assert.equal(moved.id, 'global:selene-lint');
  assert.deepEqual(listChecks(project).map(check => check.id), ['global:selene-lint']);
});

test('a file from elsewhere is untrusted, a broken one is invalid, broken state is ignored', t => {
  const unify = home(t);
  const project = folder(t);
  mkdirSync(join(project, '.unify', 'checks'), { recursive: true });
  writeFileSync(join(project, '.unify', 'checks', 'cloned.json'), JSON.stringify(definition));
  writeFileSync(join(project, '.unify', 'checks', 'broken.json'), '{ nope');
  mkdirSync(join(unify, 'check-state'), { recursive: true });
  writeFileSync(join(unify, 'check-state', 'trust.json'), '{{{');
  writeFileSync(join(unify, 'check-state', 'state.json'), 'null');
  const [broken, cloned] = listChecks(project);
  assert.match(broken.error, /Not valid JSON/);
  assert.equal(trustOf(cloned), undefined);
  assert.deepEqual(checkMemory(cloned), {});

  updateMemory(cloned, memory => { memory.paused = true; });
  appendRun(cloned, { id: '1', checkId: cloned.id, outcome: 'passed', startedAt: 1, endedAt: 2, files: [], attempt: 0 });
  appendRun(cloned, { id: '2', checkId: cloned.id, outcome: 'failed', startedAt: 3, endedAt: 4, files: [], attempt: 0 });
  assert.deepEqual(readRuns(cloned).map(run => run.id), ['2', '1']);
  removeCheck(cloned);
  assert.equal(existsSync(cloned.path), false);
  assert.deepEqual(checkMemory(cloned), {});
  assert.deepEqual(readRuns(cloned), []);
});

test('definitions are validated and clamped', () => {
  const valid = validateDefinition({ ...definition, when: ['.\\src\\*.ts'], timeoutSeconds: 99999, maxFixes: 50, cwd: 'a/./b', extra: true });
  assert.deepEqual([valid.when, valid.timeoutSeconds, valid.maxFixes, valid.cwd, valid.extra], [['src/*.ts'], 1800, 5, 'a/b', true]);
  assert.throws(() => validateDefinition({ ...definition, when: [] }), /pattern/);
  assert.throws(() => validateDefinition({ ...definition, command: 'a\nb' }), /single line/);
  assert.throws(() => validateDefinition({ ...definition, command: 'lint "{files}"' }), /quotes/);
  assert.throws(() => validateDefinition({ ...definition, cwd: '../up' }), /inside the project/);
  assert.throws(() => validateDefinition({ ...definition, cwd: 'C:/x' }), /inside the project/);
});

test('globs match like the usual tools', () => {
  const files = ['a.ts', 'src/a.ts', 'src\\deep\\b.tsx', 'src/c.test.ts', 'docs/x.md'];
  assert.deepEqual(matchFiles({ when: ['*.ts'] }, files, 'linux'), ['a.ts']);
  assert.deepEqual(matchFiles({ when: ['src/**/*.{ts,tsx}'], ignore: ['**/*.test.ts'] }, files, 'linux'), ['src/a.ts', 'src/deep/b.tsx']);
  assert.deepEqual(matchFiles({ when: ['**/?.md'] }, files, 'linux'), ['docs/x.md']);
  assert.deepEqual(matchFiles({ when: ['docs/**'] }, files, 'linux'), ['docs/x.md']);
  assert.deepEqual(matchFiles({ when: ['SRC/*.TS'] }, files, 'win32'), ['src/a.ts', 'src/c.test.ts']);
});

test('file names are quoted, risky ones left out, long lines split', () => {
  assert.equal(quoteName('-x.ts', 'linux'), "'./-x.ts'");
  assert.equal(quoteName('a & b.ts', 'win32'), '"a & b.ts"');
  assert.deepEqual(buildCommands('lint {files}', ['a b.ts', 'x";rm.ts', '%PATH%.ts', '$(boom).ts', 'n!.ts'], 'win32'), ['lint "a b.ts"']);
  assert.deepEqual(buildCommands('lint {files}', ["it's.ts"], 'linux'), []);
  assert.deepEqual(buildCommands('npm test', ['a.ts'], 'linux'), ['npm test']);
  const batches = buildCommands('lint {files} --end', ['aaaa', 'bbbb', 'cccc'], 'win32', 26);
  assert.deepEqual(batches, ['lint "aaaa" "bbbb" --end', 'lint "cccc" --end']);
  assert.equal(placeholderQuoted('a "x" {files}', 'linux'), false);
  assert.equal(placeholderQuoted("a '{files}'", 'linux'), true);
});

test('a failure signature ignores what moves between runs', () => {
  const one = failureSignature('\x1b[31mC:\\Users\\a\\AppData\\Local\\Temp\\x1\\o.js:12:3 error: bad\x1b[0m\n  12 | foo\nDone in 1.2s at 2026-01-02T10:00:00Z', 1);
  const two = failureSignature('C:\\Users\\a\\AppData\\Local\\Temp\\y9\\o.js:40:7 error: bad\n  40 | foo\nDone in 350ms at 2026-03-04T11:22:33Z', 1);
  assert.equal(one, two);
  assert.notEqual(one, failureSignature('error: other', 1));
  assert.equal(failureSignature('/a/project/x.ts(3,4): no', 2, ['/a/project']), failureSignature('x.ts(9,1): no', 2));
});

test('loop rules: fixes are limited, repeats stop, known failures are left, three stops pause', () => {
  let message = freshAttempts();
  let memory = { streak: 0, paused: false };
  const fail = signature => {
    const decision = decideFailure(signature, 2, message, memory);
    ({ message, remembered: memory } = decision);
    return decision;
  };
  assert.equal(fail('a').stop, undefined);
  assert.equal(fail('b').stop, undefined);
  assert.equal(fail('c').stop, 'maxFixes');
  message = freshAttempts();
  assert.equal(fail('c').stop, 'knownFailure');
  message = freshAttempts();
  assert.equal(fail('d').stop, undefined);
  const third = fail('d');
  assert.equal(third.stop, 'sameFailure');
  assert.equal(third.pausedNow, true);
  assert.equal(memory.paused, true);
  assert.equal(afterPass(memory, false).paused, true);
  assert.deepEqual(afterPass(memory, true), { streak: 0, paused: false });
});

test('a check runs its command over the changed files', async t => {
  const root = folder(t);
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'a b.txt'), 'x');
  const noteList = 'require("fs").appendFileSync("lists.log", process.env.UNIFY_CHANGED_FILES + "|"); ';
  writeFileSync(join(root, 'show.js'), `${noteList}console.log(JSON.stringify({ args: process.argv.slice(2), list: require("fs").readFileSync(process.env.UNIFY_CHANGED_FILES, "utf8") }))`);
  const result = await runCheck({ name: 'n', when: ['**'], command: 'node show.js {files}' }, root, ['src/a b.txt', 'src/gone.txt']);
  assert.equal(result.outcome, 'passed');
  assert.deepEqual(JSON.parse(result.output), { args: ['src/a b.txt'], list: 'src/a b.txt\nsrc/gone.txt\n' });
  assert.equal(await runCheck({ name: 'n', when: ['**'], command: 'node show.js {files}' }, root, ['src/gone.txt']), undefined);

  writeFileSync(join(root, 'fail.js'), `${noteList}process.stdout.write("x".repeat(9000)); process.exitCode = 3;`);
  const failed = await runCheck({ name: 'n', when: ['**'], command: 'node fail.js' }, root, []);
  assert.deepEqual([failed.outcome, failed.exitCode, failed.output.length, failed.truncated], ['failed', 3, 6000, true]);
  // Only the files these runs made: other checks may be using the shared temp folder right now.
  const lists = readFileSync(join(root, 'lists.log'), 'utf8').split('|').filter(Boolean);
  assert.equal(lists.length, 2);
  assert.deepEqual(lists.filter(list => existsSync(list)), []);
});

test('a check times out and can be cancelled, killing what it started', async t => {
  const root = folder(t);
  writeFileSync(join(root, 'wait.js'), 'setTimeout(() => require("fs").writeFileSync("late", ""), 4000)');
  const wait = { name: 'n', when: ['**'], command: 'node wait.js' };
  const started = Date.now();
  const timedOut = await runCheck({ ...wait, timeoutSeconds: 1 }, root, []);
  assert.equal(timedOut.outcome, 'timedOut');
  assert.match(timedOut.output, /Timed out after 1 seconds/);

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 200);
  assert.equal((await runCheck(wait, root, [], controller.signal)).outcome, 'cancelled');
  assert.ok(Date.now() - started < 3500);
  await new Promise(done => setTimeout(done, 4500));
  assert.equal(existsSync(join(root, 'late')), false);
});
