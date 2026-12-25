/** Integration checks for interface page source runs, saved data, file watching and guarded table edits. */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: ['src/engine/host/interfaceData.ts', 'src/engine/workflows/store.ts'],
  bundle: true, write: false, format: 'esm', platform: 'node', outdir: 'test-out',
  external: ['typescript'],
  plugins: [{ name: 'vscode-test', setup(builder) {
    builder.onResolve({ filter: /^vscode$/ }, () => ({ path: 'vscode', namespace: 'fake' }));
    builder.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ contents: `
      export const workspace = { getConfiguration: () => ({ get: () => undefined }) };
      export const window = {}, env = {}, Uri = { file: fsPath => ({ fsPath }) };
    ` }));
  } }],
});
const loaded = await Promise.all(bundle.outputFiles.map(file => import(`data:text/javascript;base64,${Buffer.from(file.text).toString('base64')}`)));
const api = loaded.find(module => 'handleInterfaceOpen' in module);
const store = loaded.find(module => 'workflowHash' in module);

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'unify-interface-home-'));
  const project = mkdtempSync(join(tmpdir(), 'unify-interface-project-'));
  t.after(() => {
    api.disposeInterfaceData();
    rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    rmSync(project, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const before = process.env.UNIFY_HOME;
  process.env.UNIFY_HOME = home;
  t.after(() => { if (before === undefined) delete process.env.UNIFY_HOME; else process.env.UNIFY_HOME = before; });
  const definitions = join(project, '.unify', 'interfaces');
  const workflow = join(project, '.unify', 'memory', 'workflows', 'demo');
  mkdirSync(definitions, { recursive: true });
  mkdirSync(workflow, { recursive: true });
  const manifest = { name: 'demo', runtime: 'node', entry: 'run.js', inputs: { value: { type: 'string', default: 'one' } }, version: 1 };
  writeFileSync(join(workflow, 'workflow.json'), JSON.stringify(manifest));
  writeFileSync(join(workflow, 'run.js'), `const fs = require('node:fs');
    const inputs = JSON.parse(process.env.UNIFY_WORKFLOW_INPUTS);
    console.log('::unify::' + JSON.stringify({op:'result',ok:true,summary:'done',outputs:{value:inputs.value}}));`);
  const sources = `[{id:'report',type:'workflow',workflow:'project:demo',inputs:{value:'{{choice}}'},refresh:'manual'}]`;
  const definition = text => writeFileSync(join(definitions, 'page.ts'), text);
  const page = (data = sources, blocks = `[{id:'note',type:'text',text:'Hi'}]`) =>
    definition(`export default { title:'Page', filters:[{id:'choice',type:'select',label:'Choice',options:['one','two'],value:'one'}], data:${data}, blocks:${blocks} }`);
  page();
  const posted = [];
  const host = {
    context: { globalStorageUri: { fsPath: join(home, 'storage') }, extensionPath: process.cwd() },
    sidebar: { postMessage: message => posted.push(message) },
    oauthAccounts: { getDefault: () => undefined },
  };
  const latest = () => posted.filter(message => message.type === 'interfaceDataEvent').at(-1)?.sources;
  const refresh = (filters = { choice: 'one' }, approve) => api.handleInterfaceRefresh.call(host,
    { type: 'interfaceRefresh', project, interfaceId: 'page', filters, approve });
  const open = () => api.handleInterfaceOpen.call(host, { type: 'interfaceOpen', project, interfaceId: 'page' });
  const apply = edits => api.handleInterfaceTableApply.call(host,
    { type: 'interfaceTableApply', project, interfaceId: 'page', sourceId: 'cards', edits });
  return { project, home, workflow, definition, page, host, posted, latest, refresh, open, apply };
}

async function until(predicate, timeout = 5000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error('Timed out waiting for interface event');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

test('open is idle; approval needs the current hash; successful data survives reopen', async t => {
  const f = fixture(t);
  await f.open();
  assert.equal(f.latest()[0].state, 'idle');
  assert.equal(f.latest()[0].data, undefined);
  await f.refresh({ choice: 'one' }, 'wrong');
  await until(() => f.latest()?.[0].state === 'approval');
  const hash = await store.workflowHash(f.workflow);
  assert.equal(f.latest()[0].approval.hash, hash);
  await f.refresh({ choice: 'one' }, hash);
  await until(() => f.latest()?.[0].data?.value === 'one');
  assert.equal(f.latest()[0].state, 'idle');
  await f.open();
  assert.equal(f.latest()[0].data.value, 'one');
  assert.deepEqual(f.latest()[0].filters, { choice: 'one' });
  const states = await api.readPageStates.call(f.host, f.project, 'page', {
    filters: [], sources: [{ id: 'report', type: 'workflow', workflow: 'project:demo', inputs: {}, refresh: 'manual' }], blocks: [],
  });
  assert.equal(states[0].data.value, 'one');
  assert.equal(f.posted.filter(item => item.type === 'interfaceBlockEvent').length, 0);
  f.page(`[{id:'report',type:'workflow',workflow:'project:other',inputs:{},refresh:'manual'}]`);
  api.interfacePagesChanged.call(f.host, f.project);
  await until(() => f.latest()?.[0]?.data === undefined);
  assert.equal(f.latest()[0].state, 'idle');
});

test('join, replacement, cancellation and errors keep the last successful data', async t => {
  const f = fixture(t);
  writeFileSync(join(f.workflow, 'run.js'), `setTimeout(() => console.log('::unify::' + JSON.stringify({op:'result',ok:true,summary:'done',outputs:{value:JSON.parse(process.env.UNIFY_WORKFLOW_INPUTS).value}})), 300);`);
  const hash = await store.workflowHash(f.workflow);
  await f.open();
  await f.refresh({ choice: 'one' }, hash);
  await until(() => f.latest()?.[0].state === 'running');
  await f.refresh({ choice: 'one' });
  await f.refresh({ choice: 'two' });
  await until(() => f.latest()?.[0].data?.value === 'two');
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(f.latest()[0].data.value, 'two');
  await f.refresh({ choice: 'one' });
  await until(() => f.latest()?.[0].state === 'running');
  api.handleInterfaceCancel.call(f.host, { type: 'interfaceCancel', project: f.project, interfaceId: 'page', sourceId: 'report' });
  assert.equal(f.latest()[0].state, 'idle');
  await new Promise(resolve => setTimeout(resolve, 400));
  await f.open();
  assert.equal(f.latest()[0].data.value, 'two');
  f.page(`[{id:'report',type:'workflow',workflow:'project:demo',inputs:{unknown:'x'},refresh:'manual'}]`);
  api.interfacePagesChanged.call(f.host, f.project);
  await f.refresh();
  await until(() => f.latest()?.[0].state === 'error');
  assert.match(f.latest()[0].error, /Unknown input/);
});

test('table reads, guarded edits, conflicts, custom blocks, removed sources', async t => {
  const f = fixture(t);
  const file = join(f.project, 'cards.json');
  writeFileSync(file, JSON.stringify({ Cards: { Tank: { Attack: 10, Cost: 25 } } }));
  f.page(`[{id:'cards',type:'table',file:'cards.json',path:'Cards',columns:[{id:'Attack',field:'Attack',label:'Attack'}]}]`,
    `[{id:'custom',type:'custom',file:'view.html'}]`);
  writeFileSync(join(f.project, '.unify', 'interfaces', 'view.html'), '<h1>Hi</h1>');
  await f.open();
  assert.equal(f.latest()[0].rows[0].cells.Attack.value, 10);
  assert.equal(f.posted.filter(item => item.type === 'interfaceBlockEvent').at(-1).html, '<h1>Hi</h1>');
  await f.apply([{ row: 'Tank', field: 'Attack', from: 10, to: 11 }, { row: 'Tank', field: 'Cost', from: 25, to: 30 }]);
  assert.equal(f.posted.at(-1).applied, 1);
  assert.equal(f.posted.at(-1).conflicts[0].reason, 'readonly');
  assert.equal(f.latest()[0].rows[0].cells.Attack.value, 11);
  await f.apply([{ row: 'Tank', field: 'Attack', from: 10, to: 12 }]);
  assert.equal(f.posted.at(-1).conflicts[0].reason, 'changed');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).Cards.Tank.Attack, 11);
  // Only what changed is read again.
  const count = f.posted.length;
  api.interfacePagesChanged.call(f.host, f.project);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(f.posted.length, count);
  writeFileSync(join(f.project, 'units.json'), JSON.stringify({ Units: { Jeep: { Speed: 3 } } }));
  f.page(`[{id:'units',type:'table',file:'units.json',path:'Units'}]`);
  api.interfacePagesChanged.call(f.host, f.project);
  await until(() => f.latest()?.[0]?.sourceId === 'units');
  assert.equal(f.latest()[0].rows[0].cells.Speed.value, 3);
});

test('opening a page again while a source runs still says running', async t => {
  const f = fixture(t);
  writeFileSync(join(f.workflow, 'run.js'), `setTimeout(() => console.log('::unify::' + JSON.stringify({op:'result',ok:true,summary:'done',outputs:{value:'late'}})), 500);`);
  const hash = await store.workflowHash(f.workflow);
  await f.open();
  await f.refresh({ choice: 'one' }, hash);
  await until(() => f.latest()?.[0].state === 'running');
  await f.open();
  assert.equal(f.latest()[0].state, 'running');
  await until(() => f.latest()?.[0].data?.value === 'late');
  assert.equal(f.latest()[0].state, 'idle');
});

test('outside-project table paths are rejected', async t => {
  const f = fixture(t);
  f.page(`[{id:'cards',type:'table',file:'../missing.json',path:''}]`);
  await f.open();
  assert.equal(f.latest()[0].state, 'error');
  assert.match(f.latest()[0].error, /inside the project/);
});

test('oversized workflow output reports error rather than replacing saved data', async t => {
  const f = fixture(t);
  writeFileSync(join(f.workflow, 'run.js'), `console.log('::unify::' + JSON.stringify({op:'result',ok:true,summary:'done',outputs:{huge:'a'.repeat(2*1024*1024+1)}}));`);
  await f.open();
  await f.refresh({ choice: 'one' }, await store.workflowHash(f.workflow));
  await until(() => f.latest()?.[0].state === 'error');
  assert.match(f.latest()[0].error, /too large/);
  await f.open();
  assert.equal(f.latest()[0].data, undefined);
});

test('a 2-second poll publishes updated table rows and custom HTML', async t => {
  const f = fixture(t);
  const file = join(f.project, 'cards.json');
  const html = join(f.project, '.unify', 'interfaces', 'view.html');
  writeFileSync(file, JSON.stringify({ Cards: { Tank: { Attack: 1 } } }));
  writeFileSync(html, '<p>one</p>');
  f.page(`[{id:'cards',type:'table',file:'cards.json',path:'Cards'}]`, `[{id:'custom',type:'custom',file:'view.html'}]`);
  await f.open();
  await until(() => f.latest()?.[0].rows?.[0]?.cells.Attack.value === 1);
  // Allow the first poll to take its baseline before changing the file.
  await new Promise(resolve => setTimeout(resolve, 2100));
  writeFileSync(file, JSON.stringify({ Cards: { Tank: { Attack: 2 } } }));
  writeFileSync(html, '<p>two</p>');
  await until(() => f.latest()?.[0].rows?.[0]?.cells.Attack.value === 2, 6000);
  await until(() => f.posted.filter(item => item.type === 'interfaceBlockEvent').at(-1)?.html === '<p>two</p>');
});
