import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

async function load(entry, name) {
  const bundle = await build({ entryPoints: [resolve(entry)], bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent' });
  return import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}#${name}`);
}

const { ChatStore } = await load('src/engine/host/chatStore.ts', 'chat-store');
const { JsonMemento } = await load('src/shim/vscode/state.ts', 'state');

async function scratch() {
  return mkdtemp(join(tmpdir(), 'unify-chat-store-'));
}

function sourceOf(timelines, transcripts) {
  return { timeline: id => timelines[id], transcript: id => transcripts.get(id) };
}

function memory(values) {
  return {
    get: (key, fallback) => key in values ? values[key] : fallback,
    update: async (key, value) => {
      if (value === undefined) delete values[key];
      else values[key] = value;
    },
  };
}

const KEYS = { timelines: 'timelines', transcripts: 'transcripts' };

test('migration writes per-chat files, then removes the old keys', async () => {
  const root = await scratch();
  try {
    const values = {
      timelines: { a: { timeline: [{ id: '1' }], subagents: {} }, b: { timeline: [], subagents: {} } },
      transcripts: { a: [{ role: 'user', text: 'hi' }] },
      other: 7,
    };
    const store = new ChatStore(join(root, 'chats'), sourceOf({}, new Map()));
    await store.migrateLegacy(memory(values), KEYS);
    assert.equal('timelines' in values, false);
    assert.equal('transcripts' in values, false);
    assert.equal(values.other, 7);
    const loaded = await new ChatStore(join(root, 'chats'), sourceOf({}, new Map())).loadAll();
    assert.deepEqual(Object.keys(loaded.timelines).sort(), ['a', 'b']);
    assert.deepEqual(loaded.transcripts.get('a'), [{ role: 'user', text: 'hi' }]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('migration keeps the keys if the files cannot be written', async () => {
  const root = await scratch();
  try {
    await writeFile(join(root, 'chats'), 'a file where the folder should be');
    const values = { timelines: { a: { timeline: [], subagents: {} } } };
    const store = new ChatStore(join(root, 'chats'), sourceOf({}, new Map()));
    await assert.rejects(store.migrateLegacy(memory(values), KEYS));
    assert.ok('timelines' in values);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('flush writes only the dirty chats, with their latest state', async () => {
  const root = await scratch();
  try {
    const folder = join(root, 'chats');
    const timelines = { a: { timeline: [{ id: 'old' }], subagents: {} }, b: { timeline: [], subagents: {} } };
    const transcripts = new Map([['a', [{ role: 'user', text: 'one' }]]]);
    const store = new ChatStore(folder, sourceOf(timelines, transcripts), 10_000);
    store.markDirty('a');
    store.markDirty('b', ['timeline']);
    await store.flush();
    assert.deepEqual((await readdir(folder)).sort(), ['a.timeline.jsonl', 'a.transcript.jsonl', 'b.timeline.jsonl']);
    const untouched = await readFile(join(folder, 'b.timeline.jsonl'), 'utf8');

    timelines.a = { timeline: [{ id: 'new' }], subagents: {} };
    timelines.b = { timeline: [{ id: 'changed but not dirty' }], subagents: {} };
    store.schedule('a', ['timeline']);
    store.schedule('a', ['timeline']);
    await store.flush();
    assert.deepEqual((await store.loadAll()).timelines.a, timelines.a);
    assert.equal(await readFile(join(folder, 'b.timeline.jsonl'), 'utf8'), untouched);
    assert.equal(store.hasDirty(), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('debounced saves fire on their own', async () => {
  const root = await scratch();
  try {
    const timelines = { a: { timeline: [], subagents: {} } };
    const store = new ChatStore(join(root, 'chats'), sourceOf(timelines, new Map()), 20);
    store.schedule('a', ['timeline']);
    await new Promise(done => setTimeout(done, 200));
    assert.ok(existsSync(join(root, 'chats', 'a.timeline.jsonl')));
    await store.flush();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('delete removes both files and later flushes do not bring them back', async () => {
  const root = await scratch();
  try {
    const folder = join(root, 'chats');
    const timelines = { a: { timeline: [], subagents: {} } };
    const transcripts = new Map([['a', []]]);
    const store = new ChatStore(folder, sourceOf(timelines, transcripts));
    store.markDirty('a');
    await store.flush();
    assert.equal((await readdir(folder)).length, 2);
    store.markDirty('a');
    delete timelines.a;
    transcripts.delete('a');
    await store.delete('a');
    await store.flush();
    assert.deepEqual(await readdir(folder), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('rapid flushes of one chat never overlap and the last state wins', async () => {
  const root = await scratch();
  try {
    const timelines = { a: { timeline: [], subagents: {} } };
    const store = new ChatStore(join(root, 'chats'), sourceOf(timelines, new Map()));
    for (let step = 0; step < 20; step++) {
      timelines.a = { timeline: [{ id: String(step) }], subagents: {} };
      store.markDirty('a', ['timeline']);
      void store.flushDirty();
    }
    await store.flush();
    const saved = (await store.loadAll()).timelines.a;
    assert.equal(saved.timeline[0].id, '19');
    assert.deepEqual((await readdir(join(root, 'chats'))).filter(name => name.endsWith('.tmp')), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('appends transcript growth and rewrites changed transcript prefixes', async () => {
  const root = await scratch();
  try {
    const items = [{ role: 'user', text: 'first' }];
    const store = new ChatStore(root, sourceOf({}, new Map([['a', items]])));
    store.markDirty('a', ['transcript']); await store.flush();
    const file = join(root, 'a.transcript.jsonl');
    const first = await readFile(file, 'utf8');
    items.push({ role: 'assistant', text: 'second' });
    store.markDirty('a', ['transcript']); await store.flush();
    assert.ok((await readFile(file, 'utf8')).startsWith(first));
    items[0] = { role: 'user', text: 'edited' };
    store.markDirty('a', ['transcript']); await store.flush();
    assert.deepEqual((await store.loadAll()).transcripts.get('a'), items);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('loads legacy JSON and tolerates a torn final JSONL record', async () => {
  const root = await scratch();
  try {
    await writeFile(join(root, 'a.transcript.json'), JSON.stringify([{ role: 'user', text: 'legacy' }]));
    await writeFile(join(root, 'b.transcript.jsonl'), '{"op":"init"}\n{"op":"add","item":{"role":"user","text":"safe"}}\n{"op":"add","item":');
    const store = new ChatStore(root, sourceOf({}, new Map()));
    const loaded = await store.loadAll();
    assert.equal(loaded.transcripts.get('a')[0].text, 'legacy');
    assert.equal(loaded.transcripts.get('b')[0].text, 'safe');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('JsonMemento writes asynchronously, coalesces, and the promise covers the update', async () => {
  const root = await scratch();
  try {
    const file = join(root, 'state.json');
    const memento = new JsonMemento(file);
    const first = memento.update('x', 1);
    const second = memento.update('y', 2);
    assert.equal(existsSync(file), false);
    await Promise.all([first, second]);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { x: 1, y: 2 });
    const writing = memento.flush();
    void memento.update('z', 3);
    await memento.flush();
    await writing;
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { x: 1, y: 2, z: 3 });
    assert.equal(memento.chatsFolder, join(root, 'state-chats'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function savedTimeline(store, id) {
  return (await store.loadAll()).timelines[id];
}

test('in-place edits inside the recent window are saved without a full rewrite', async () => {
  const root = await scratch();
  try {
    const timeline = [{ id: 'user', text: 'hi' }, { id: 'answer', text: 'part' }];
    const timelines = { a: { timeline, subagents: {} } };
    const store = new ChatStore(root, sourceOf(timelines, new Map()));
    store.markDirty('a', ['timeline']);
    await store.flush();
    timeline[1].text += ' and the rest';
    store.markDirty('a', ['timeline']);
    await store.flush();
    assert.equal((await savedTimeline(store, 'a')).timeline[1].text, 'part and the rest');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a full save catches in-place edits older than the recent window', async () => {
  const root = await scratch();
  try {
    const timeline = Array.from({ length: 200 }, (_, index) => ({ id: String(index), state: 'running' }));
    const timelines = { a: { timeline, subagents: {} } };
    const store = new ChatStore(root, sourceOf(timelines, new Map()));
    store.markDirty('a', ['timeline']);
    await store.flush();
    timeline[3].state = 'complete';
    store.markDirty('a', ['timeline'], { full: true });
    await store.flush();
    const saved = await savedTimeline(store, 'a');
    assert.equal(saved.timeline.length, 200);
    assert.equal(saved.timeline[3].state, 'complete');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('items that slide out of the recent window keep their latest content', async () => {
  const root = await scratch();
  try {
    const timeline = Array.from({ length: 64 }, (_, index) => ({ id: String(index), text: 'old' }));
    const timelines = { a: { timeline, subagents: {} } };
    const store = new ChatStore(root, sourceOf(timelines, new Map()));
    store.markDirty('a', ['timeline']);
    await store.flush();
    // Edit the first item while it is still recent, then push it out of the window in the same save.
    timeline[0].text = 'edited';
    for (let index = 64; index < 70; index++) timeline.push({ id: String(index), text: 'new' });
    store.markDirty('a', ['timeline']);
    await store.flush();
    const saved = await savedTimeline(store, 'a');
    assert.equal(saved.timeline.length, 70);
    assert.equal(saved.timeline[0].text, 'edited');
    assert.deepEqual(saved, JSON.parse(JSON.stringify(timelines.a)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('running subagents are re-saved as their output grows', async () => {
  const root = await scratch();
  try {
    const child = { id: 'child', title: 'Helper', state: 'running', messages: [{ id: 'm', role: 'assistant', text: 'one' }] };
    const timelines = { a: { timeline: [{ id: 'user' }], subagents: { child } } };
    const store = new ChatStore(root, sourceOf(timelines, new Map()));
    store.markDirty('a', ['timeline']);
    await store.flush();
    child.messages[0].text += ' two';
    child.state = 'complete';
    store.markDirty('a', ['timeline']);
    await store.flush();
    const saved = await savedTimeline(store, 'a');
    assert.equal(saved.subagents.child.messages[0].text, 'one two');
    assert.equal(saved.subagents.child.state, 'complete');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('many small saves compact the log and still load the latest state', async () => {
  const root = await scratch();
  try {
    const timeline = [{ id: 'answer', text: '' }];
    const timelines = { a: { timeline, subagents: {} } };
    const store = new ChatStore(root, sourceOf(timelines, new Map()));
    for (let step = 0; step < 400; step++) {
      timeline[0].text += 'x';
      store.markDirty('a', ['timeline']);
      await store.flush();
    }
    const lines = (await readFile(join(root, 'a.timeline.jsonl'), 'utf8')).trim().split('\n');
    assert.ok(lines.length <= 260, `log has ${lines.length} records`);
    assert.equal((await savedTimeline(store, 'a')).timeline[0].text.length, 400);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
