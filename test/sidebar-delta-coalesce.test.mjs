import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SidebarDeltaCoalescer } from '../dist/sidebar/deltaCoalescer.mjs';
import { previewJson } from '../dist/host/jsonPreview.mjs';

test('consecutive assistant deltas batch, other entries and events flush in order', () => {
  const sent = [];
  const coalescer = new SidebarDeltaCoalescer(message => { sent.push(message); return Promise.resolve(true); }, 1000);
  assert.equal(coalescer.post({ type: 'assistantDelta', sessionId: 'a', entryId: '1', text: 'one' }), undefined);
  coalescer.post({ type: 'assistantDelta', sessionId: 'a', entryId: '1', text: 'two' });
  coalescer.post({ type: 'assistantDelta', sessionId: 'a', entryId: '2', text: 'three' });
  const delivered = coalescer.post({ type: 'runState', sessionId: 'a', state: 'idle' });
  assert.ok(delivered?.then);
  assert.deepEqual(sent.map(message => message.text || message.type), ['onetwo', 'three', 'runState']);
  coalescer.flush();
  assert.equal(sent.length, 3);
});

test('subagent pure text appends batch but metadata updates do not', () => {
  const sent = [];
  const coalescer = new SidebarDeltaCoalescer(message => { sent.push(message); return undefined; }, 1000);
  coalescer.post({ type: 'subagentEvent', sessionId: 'a', agentId: 'b', messageId: 'm', text: 'hello' });
  coalescer.post({ type: 'subagentEvent', sessionId: 'a', agentId: 'b', messageId: 'm', text: ' world' });
  coalescer.post({ type: 'subagentEvent', sessionId: 'a', agentId: 'b', state: 'complete' });
  assert.deepEqual(sent.map(message => message.text || message.state), ['hello world', 'complete']);
});

test('the timer eventually delivers a lone delta', async () => {
  const sent = [];
  const coalescer = new SidebarDeltaCoalescer(message => { sent.push(message); return undefined; }, 1);
  coalescer.post({ type: 'assistantDelta', sessionId: 'a', text: 'ready' });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(sent[0].text, 'ready');
});

test('JSON preview never traverses a huge edit body', () => {
  const input = { file_path: 'src/file.ts', content: 'x'.repeat(1_000_000) };
  const preview = previewJson(input, 500);
  assert.ok(preview.includes('src/file.ts'));
  assert.equal(preview.length, 500);
  assert.equal(previewJson({ a: 1, b: true }), '{"a":1,"b":true}');
});
