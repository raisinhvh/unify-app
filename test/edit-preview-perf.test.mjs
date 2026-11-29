import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';

const load = async entry => {
  const bundled = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'esm' });
  return import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);
};
const { buildEditPreview } = await load('src/engine/runtime/editPreview.ts');
const { LiveEdits } = await load('src/engine/unify/liveEdits.ts');
const preview = (name, input, files = {}, streaming = false) => buildEditPreview({ name, input, files, streaming, displayPath: path => path });

const numbered = (count, prefix = 'line') => Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`);
const timed = work => {
  const started = performance.now();
  const value = work();
  return { value, ms: performance.now() - started };
};

test('a scattered rewrite of a 20k-line file builds a real diff quickly', () => {
  const original = numbered(20000);
  const rewritten = original.map((line, index) => (index % 500 === 0 ? `${line} changed` : line));
  const files = { big: original.join('\n') };
  preview('Write', { path: 'big', content: rewritten.join('\n') }, files);
  const { value, ms } = timed(() => preview('Write', { path: 'big', content: rewritten.join('\n') }, files));
  assert.equal(value.additions, 40);
  assert.equal(value.deletions, 40);
  assert.ok(ms < 200, `took ${ms.toFixed(1)} ms`);
});

test('a rewrite that shifts every line still diffs as inserts, not a wholesale replacement', () => {
  const original = numbered(20000);
  const shifted = ['new first', ...original.slice(0, 10000), 'middle', ...original.slice(10000)];
  const { value, ms } = timed(() => preview('Write', { path: 'big', content: shifted.join('\n') }, { big: original.join('\n') }));
  assert.equal(value.additions, 2);
  assert.equal(value.deletions, 0);
  assert.ok(ms < 200, `took ${ms.toFixed(1)} ms`);
});

test('a two-line edit in a 50k-line file is fast', () => {
  const content = numbered(50000).join('\n');
  const files = { big: content };
  const input = { path: 'big', old_string: 'line 25000\nline 25001', new_string: 'a\nb' };
  preview('Edit', input, files);
  const { value, ms } = timed(() => preview('Edit', input, files));
  assert.equal(value.additions, 2);
  assert.equal(value.deletions, 2);
  assert.ok(ms < 100, `took ${ms.toFixed(1)} ms`);
});

test('a fully different large file stays bounded and falls back to remove plus add', () => {
  const { value, ms } = timed(() => preview('Write', { path: 'x', content: numbered(8000, 'new').join('\n') }, { x: numbered(8000, 'old').join('\n') }));
  assert.equal(value.additions, 8000);
  assert.equal(value.deletions, 8000);
  assert.equal(value.lines.length, 400);
  assert.equal(value.truncated, true);
  assert.ok(ms < 300, `took ${ms.toFixed(1)} ms`);
});

test('small cases keep their rows', () => {
  const result = preview('Write', { path: 'x', content: 'a\nB\nc\nd\ne' }, { x: 'a\nb\nc\nd' });
  assert.deepEqual(result.lines, [
    { kind: 'context', text: 'a', oldLine: 1, newLine: 1 },
    { kind: 'removed', text: 'b', oldLine: 2 },
    { kind: 'added', text: 'B', newLine: 2 },
    { kind: 'context', text: 'c', oldLine: 3, newLine: 3 },
    { kind: 'context', text: 'd', oldLine: 4, newLine: 4 },
    { kind: 'added', text: 'e', newLine: 5 },
  ]);
  const moved = preview('Write', { path: 'x', content: 'x\na\nb\ny' }, { x: 'a\nb\nc' });
  assert.equal(moved.additions, 2);
  assert.equal(moved.deletions, 1);
});

test('streamed edit updates are throttled but finish() is exact', () => {
  const folder = mkdtempSync(join(tmpdir(), 'unify-live-'));
  try {
    writeFileSync(join(folder, 'a.txt'), numbered(30).join('\n'));
    const live = new LiveEdits(folder);
    const first = live.update('t', 'Write', { path: 'a.txt', content: 'one' }, true);
    assert.equal(first.streaming, true);
    const final = numbered(30).map(line => (line === 'line 5' ? 'FIVE' : line)).join('\n');
    const second = live.update('t', 'Write', { path: 'a.txt', content: final }, true);
    assert.equal(second, first, 'a rebuild right after another returns the cached preview');
    const finished = live.finish('t');
    assert.equal(finished.streaming, false);
    assert.equal(finished.additions, 1);
    assert.equal(finished.deletions, 1);
    assert.equal(finished.lines.find(line => line.kind === 'added').text, 'FIVE');

    live.update('u', 'Write', { path: 'a.txt', content: 'one' }, true);
    const exact = live.update('u', 'Write', { path: 'a.txt', content: final }, false);
    assert.equal(exact.additions, 1);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
