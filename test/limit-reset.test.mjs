import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { limitResetTime, RESET_MARGIN_MS } from '../dist/schedule/limitReset.mjs';
import { parseSlash } from '../dist/slash/registry.mjs';

const now = 1_000_000;
const usage = metrics => ({ status: 'ready', metrics, fetchedAt: now });

test('/resetresume parses with an optional prompt', () => {
  assert.deepEqual(parseSlash('/resetresume'), { name: 'resetresume', args: '' });
  assert.deepEqual(parseSlash('/resetresume keep going'), { name: 'resetresume', args: 'keep going' });
});

test('waits for the last used-up window of the earliest account to reopen', () => {
  const result = limitResetTime([
    { label: 'A', usage: usage([{ label: '5h', value: '100% used', usedPercent: 100, resetsAt: now + 5000 }, { label: 'week', value: '100% used', usedPercent: 100, resetsAt: now + 9000 }]) },
    { label: 'B', usage: usage([{ label: '5h', value: '100% used', usedPercent: 100, resetsAt: now + 7000 }, { label: 'week', value: '40% used', usedPercent: 40, resetsAt: now + 1 }]) },
  ], now);
  assert.deepEqual(result, { dueAt: now + 7000 + RESET_MARGIN_MS, label: 'B' });
});

test('an account with room left means there is nothing to wait for', () => {
  const result = limitResetTime([{ label: 'A', usage: usage([{ label: '5h', value: '20% used', usedPercent: 20 }]) }], now);
  assert.match(result.error, /not at its usage limit/);
});

test('a limit without a reset time, or no usage at all, is reported', () => {
  assert.match(limitResetTime([{ label: 'A', usage: usage([{ label: '5h', value: '100% used', usedPercent: 100 }]) }], now).error, /reset time/);
  assert.match(limitResetTime([{ label: 'A' }], now).error, /reset time/);
  assert.match(limitResetTime([], now).error, /no account/);
});
