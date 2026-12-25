/** Pure expression grammar, security and row evaluation regression tests. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileExpression, compareValues, lookupName, rowScope, toRows } from '../dist/unify/pageExpression.mjs';

const run = (text, values = {}) => compileExpression(text).evaluate({ values });

test('arithmetic, precedence, lazy branches, null and missing fields', () => {
  assert.equal(run('27 / .45'), 60);
  assert.equal(run('2 + 3 * (4 - 1)'), 11);
  assert.equal(run('missing ?? 42'), 42);
  assert.equal(run('false && 1 / 0'), false);
  assert.equal(run('if(true, 2, 1 / 0)'), 2);
  assert.equal(run('missing.field'), undefined);
  assert.equal(run('1 / 0'), undefined);
  assert.deepEqual(compileExpression('Attack / Interval').names, ['Attack', 'Interval']);
});

test('rows, aggregate functions and parent scope', () => {
  const values = { rows: [{ Cost: 2 }, { Cost: 4 }, { Cost: 9 }] };
  assert.equal(run('sum(rows, Cost)', values), 15);
  assert.equal(run('avg(filter(rows, Cost > 3), Cost)', values), 6.5);
  assert.equal(run('last(map(rows, Cost * 2))', values), 18);
  assert.equal(run('rows.Cost[-1]', values), 9);
  assert.equal(rowScope({ a: 1 }, 0, { values: { outer: 'outer' } }).values.a, 1);
  assert.deepEqual(toRows({ A: 1 }), [{ key: 'A', value: 1 }]);
  assert.ok(compareValues(4, '4') < 0);
});

test('prototype fields are own-data-only, never methods or constructors', () => {
  assert.equal(run('data.constructor', { data: {} }), undefined);
  assert.equal(run('data.__proto__', { data: {} }), undefined);
  assert.equal(lookupName({ values: {} }, 'constructor'), undefined);
  assert.throws(() => compileExpression('constructor(1)'), /no function/i);
  assert.throws(() => compileExpression('__proto__(1)'), /no function/i);
  const own = JSON.parse('{"__proto__":17,"constructor":19}');
  assert.equal(run('data.__proto__', { data: own }), 17);
  assert.equal(run('data.constructor', { data: own }), 19);
});

test('syntax, nesting and work limits give short expression errors', () => {
  assert.throws(() => compileExpression('badFunction()'), /no function/i);
  assert.throws(() => compileExpression('Math.random()'), /Unexpected/i);
  assert.throws(() => compileExpression('('.repeat(70) + '1' + ')'.repeat(70)), /nested too deeply/i);
  assert.throws(() => compileExpression('x'.repeat(1100)), /longer than/);
  assert.throws(() => run('list.value', { list: new Array(2_000_001).fill({ value: 1 }) }), /too much work/);
});
