/** Filter presets, UTC dates, placeholders and hostile keys for pure interface pages. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveRange, filterValues, fillInputs, inputFilters, usedFilterValues } from '../dist/unify/interfacePage.mjs';

const range = { id: 'range', type: 'dateRange', label: 'Period', options: [7, 28], value: '28d' };
const server = { id: 'server', type: 'select', label: 'Server', options: [{ value: 'live', label: 'Live' }], value: 'live' };
const now = Date.UTC(2025, 2, 1, 23, 59, 59);

test('28 complete UTC days exclude the current day across February', () => {
  assert.deepEqual(resolveRange('28d', now), { days: 28, start: '2025-02-01', end: '2025-03-01', last: '2025-02-28' });
  assert.deepEqual(resolveRange('2024-02-28..2024-02-29', now), { days: 2, start: '2024-02-28', end: '2024-03-01', last: '2024-02-29' });
  assert.equal(resolveRange('2025-02-29..2025-03-01', now), undefined);
  assert.equal(resolveRange('2025-03-03..2025-03-01', now), undefined);
  assert.equal(resolveRange('0d', now), undefined);
});

test('filters validate selections, fill typed placeholders and retain only dependencies', () => {
  assert.deepEqual(filterValues([range, server], { range: 'nonsense', server: 'bad' }), { range: '28d', server: 'live' });
  const inputs = { days: '{{range.days}}', from: '{{range.start}}', to: '{{range.end}}', description: '{{server}}: {{range.last}}', nested: [{ filter: '{{range}}' }] };
  const output = fillInputs(inputs, [range, server], { range: '28d', server: 'live' }, now);
  assert.equal(output.days, 28);
  assert.equal(output.from, '2025-02-01');
  assert.equal(output.to, '2025-03-01');
  assert.equal(output.description, 'live: 2025-02-28');
  assert.equal(output.nested[0].filter, '28d');
  assert.deepEqual(inputFilters(inputs), ['range', 'server']);
  assert.deepEqual(usedFilterValues({ inputs }, { range: '28d', server: 'live', unused: 'x' }), { range: '28d', server: 'live' });
});

test('a filter named __proto__ must remain own data, not vanish', () => {
  const filter = { ...server, id: '__proto__' };
  const output = filterValues([filter], Object.assign(Object.create(null), { __proto__: 'live' }));
  assert.equal(Object.hasOwn(output, '__proto__'), true);
  assert.equal(output.__proto__, 'live');
});
