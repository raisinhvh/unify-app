import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBrowserArgs, BROWSER_TOOL_INFO } from '../dist/browser/tool.mjs';

const valid = [
  [{ action: 'open', url: 'https://example.org' }, { type: 'open', url: 'https://example.org' }],
  [{ action: 'navigate', url: 'https://example.org' }, { type: 'navigate', url: 'https://example.org' }],
  [{ action: 'click', ref: 2, double: true }, { type: 'click', ref: 2, double: true }],
  [{ action: 'type', selector: '#q', text: 'hello', submit: true }, { type: 'type', selector: '#q', text: 'hello', submit: true }],
  [{ action: 'scroll', direction: 'down', amount: 300 }, { type: 'scroll', direction: 'down', amount: 300 }],
  [{ action: 'evaluate', text: 'document.title' }, { type: 'evaluate', expression: 'document.title' }],
  [{ action: 'tabs', tab_action: 'switch', index: 0 }, { type: 'tabs', action: 'switch', index: 0 }],
  [{ action: 'dialog', accept: false }, { type: 'dialog', accept: false }],
  [{ action: 'screenshot', full_page: true }, { type: 'screenshot', fullPage: true }],
  [{ action: 'sign_in', text: 'Sign in to GitHub to read the private repo' }, { type: 'sign_in', reason: 'Sign in to GitHub to read the private repo' }],
  [{ action: 'sign_in' }, { type: 'sign_in' }],
];

test('browser tool schema offers one browser entry', () => {
  assert.equal(BROWSER_TOOL_INFO.name, 'browser');
  assert.equal(BROWSER_TOOL_INFO.inputSchema.required[0], 'action');
});

test('browser parser maps valid actions and screenshot options', () => {
  for (const [input, expected] of valid) {
    const result = parseBrowserArgs(input);
    assert.deepEqual(JSON.parse(JSON.stringify(result.action)), expected, JSON.stringify(input));
    assert.equal(result.screenshot, input.action === 'screenshot');
  }
  assert.equal(parseBrowserArgs({ action: 'snapshot', screenshot: true }).screenshot, true);
});

test('browser parser rejects malformed and mismatched arguments', () => {
  for (const input of [null, [], {}, { action: 'evil' }, { action: 'snapshot', url: 'x' }, { action: 'navigate' }, { action: 'click' }, { action: 'click', ref: 0 }, { action: 'click', ref: 1, selector: 'a' }, { action: 'hover', x: 2 }, { action: 'scroll', amount: -1 }, { action: 'type', ref: 1 }, { action: 'press', key: '' }, { action: 'wait', ms: 40000 }, { action: 'tabs', tab_action: 'switch' }, { action: 'tabs', tab_action: 'list', index: 1 }, { action: 'dialog' }, { action: 'evaluate', text: ' ' }, { action: 'close', screenshot: 'yes' }, { action: 'open', unexpected: true }, { action: 'sign_in', url: 'https://example.org' }, { action: 'sign_in', text: 5 }]) {
    assert.equal(typeof parseBrowserArgs(input).error, 'string', JSON.stringify(input));
  }
});
