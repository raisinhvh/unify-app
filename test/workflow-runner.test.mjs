import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/engine/workflows/runner.ts'], bundle: true, platform: 'node', format: 'esm', write: false, packages: 'external' });
const { startWorkflow } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

async function execute(script, timeoutMinutes = 1, cancel = false) {
  const folder = mkdtempSync(join(tmpdir(), 'unify-workflow-runner-'));
  const runDir = join(folder, 'run');
  mkdirSync(runDir);
  writeFileSync(join(folder, 'main.cjs'), script);
  const run = { runId: 'fixture', name: 'fixture', path: folder, scope: 'project', state: 'running', startedAt: Date.now(), startedBy: 'test', elements: [], log: [], logTotal: 0, runDir };
  const snapshots = [];
  const running = startWorkflow({ run, manifest: { name: 'fixture', runtime: 'node', entry: 'main.cjs', timeoutMinutes }, inputs: {}, cwd: folder, extensionPath: folder, onSnapshot: item => snapshots.push(item), resolveMedia: () => undefined, nodePath: process.execPath });
  if (cancel) setTimeout(() => running.cancel(), 100);
  const result = await running.finished;
  const log = readFileSync(join(runDir, 'log.txt'), 'utf8');
  rmSync(folder, { recursive: true, force: true });
  return { result, snapshots, log };
}

test('workflow line protocol preserves set order, clamps and captures output', async () => {
  const script = `for (let i = 0; i < 30; i++) console.log('::unify::' + JSON.stringify({op:'set',id:'id'+i,element:{type:'text',text:'x'.repeat(2500)}}));
console.log('::unify::' + JSON.stringify({op:'set',id:'id0',element:{type:'text',text:'updated'}}));
console.log('plain output'); console.error('stderr output');
console.log('::unify::' + JSON.stringify({op:'result',ok:true,summary:'Complete'}));`;
  const { result, snapshots, log } = await execute(script);
  assert.equal(result.state, 'done');
  assert.equal(result.summary, 'Complete');
  assert.equal(result.elements.length, 24);
  assert.deepEqual(result.elements.slice(0, 2).map(e => e.id), ['id0', 'id1']);
  assert.equal(result.elements[0].element.text, 'updated');
  assert.equal(result.elements[1].element.text.length, 2000);
  assert.match(log, /plain output/);
  assert.match(log, /stderr output/);
  assert.ok(snapshots.length < 15, `expected coalescing, got ${snapshots.length}`);
});

test('workflow exit failure uses last stderr line', async () => {
  const { result } = await execute("console.error('failure detail'); process.exit(3)");
  assert.equal(result.state, 'failed');
  assert.equal(result.summary, 'failure detail');
});

test('workflow cancel kills the process', async () => {
  const { result } = await execute('setInterval(() => {}, 1000)', 1, true);
  assert.equal(result.state, 'cancelled');
});

test('workflow timeout kills the process', async () => {
  const { result } = await execute('setInterval(() => {}, 1000)', 0.001);
  assert.equal(result.state, 'failed');
  assert.equal(result.summary, 'Workflow timed out');
});
