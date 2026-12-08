import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const bundle = process.env.UNIFY_WORKFLOW_TEST_BUNDLE || join(tmpdir(), `workflow-store-${process.pid}.mjs`);
if (!process.env.UNIFY_WORKFLOW_TEST_BUNDLE) {
  await build({ entryPoints: ['src/engine/workflows/store.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm' });
}
const store = await import(pathToFileURL(bundle).href);

test('workflow store lists, resolves, validates, hashes and persists', async () => {
  const base = await mkdtemp(join(tmpdir(), 'workflow-store-'));
  const previous = process.env.UNIFY_HOME;
  process.env.UNIFY_HOME = join(base, 'home');
  const project = join(base, 'project');
  const root = join(project, '.unify', 'memory', 'workflows');
  try {
    assert.equal(store.workflowRoots(project).length, 2);
    assert.deepEqual(store.listWorkflows(project), []);
    const created = store.createWorkflow('project', ['art', 'blender'], 'render-scene', 'python', project);
    assert.equal(created.id, 'project:art/blender/render-scene');
    assert.equal(created.topic.join('/'), 'art/blender');
    assert.equal(created.manifest.entry, 'main.py');
    assert.match(await readFile(join(created.path, 'main.py'), 'utf8'), /import unify_workflow as wf/);
    assert.equal(store.resolveWorkflow(created.id, project)?.path, created.path);
    assert.equal(store.resolveWorkflow(join(created.path, 'workflow.json'), project)?.id, created.id);
    assert.equal(store.resolveWorkflow('.unify/memory/workflows/art/blender/render-scene', project)?.id, created.id);
    const invalid = join(root, 'bad');
    await mkdir(invalid);
    await writeFile(join(invalid, 'workflow.json'), '{"name":"bad","runtime":"python","entry":"missing.py"}');
    assert.match(store.listWorkflows(project).find(item => item.id === 'project:bad').error, /entry/);
    const manifest = { ...created.manifest, inputs: {
      count: { type: 'integer', required: true }, enabled: { type: 'boolean', default: false }, mode: { type: 'enum', options: ['fast', 'slow'] }, rate: { type: 'number' },
    } };
    assert.deepEqual(store.validateInputs(manifest, { count: '3', enabled: 'true', mode: 'fast', rate: '1.25' }).values, { count: 3, enabled: true, mode: 'fast', rate: 1.25 });
    assert.match(store.validateInputs(manifest, { surprise: 1, mode: 'wrong' }).error, /Unknown input.*Missing required input.*must be one of/);
    const original = store.workflowHash(created.path);
    await writeFile(join(created.path, 'README.md'), 'Edited docs');
    assert.equal(store.workflowHash(created.path), original);
    await writeFile(join(created.path, 'main.py'), 'print("changed")');
    const hash = store.workflowHash(created.path);
    assert.notEqual(hash, original);
    assert.equal(store.isTrusted(hash), false);
    store.trustWorkflow(hash, created.path);
    assert.equal(store.isTrusted(hash), true);
    const record = { runId: 'run-1', workflowId: created.id, state: 'running', startedAt: 1, startedBy: 'Main' };
    store.appendRunRecord(record);
    store.appendRunRecord({ ...record, state: 'done', endedAt: 2 });
    store.appendRunRecord({ ...record, runId: 'run-2' });
    await writeFile(join(base, 'home', 'workflow-runs', 'history.jsonl'), 'bad\n', { flag: 'a' });
    assert.deepEqual(store.listRunRecords(created.id).map(item => [item.runId, item.state]), [['run-2', 'running'], ['run-1', 'done']]);
    assert.throws(() => store.createWorkflow('project', ['art', 'blender'], 'render-scene', 'node', project), /already exists/);
    assert.throws(() => store.createWorkflow('global', [], 'Bad Name', 'node'), /kebab-case/);
  } finally {
    if (previous === undefined) delete process.env.UNIFY_HOME;
    else process.env.UNIFY_HOME = previous;
    await rm(base, { recursive: true, force: true });
    if (!process.env.UNIFY_WORKFLOW_TEST_BUNDLE) await rm(bundle, { force: true });
  }
});
