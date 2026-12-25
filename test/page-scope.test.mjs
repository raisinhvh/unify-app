/** Pure page-scope tests for pending edits, formulas, guarded fields and blocks. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateTable, formulaOrder, pageScope, chartData, tableData, statData } from '../dist/unify/pageScope.mjs';

const source = {
  id: 'cards', type: 'table', file: 'Cards.luau', path: 'Cards', where: 'Attack != null',
  columns: [
    { id: 'Attack', field: 'Attack', label: 'Attack' },
    { id: 'Interval', field: 'Interval', label: 'Interval' },
    { id: 'dps', formula: 'Attack / Interval', label: 'DPS' },
    { id: 'double', formula: 'dps * 2', label: 'Double' },
  ],
};
const rows = [
  { key: 'Tank', line: 1, cells: { Attack: { value: 15, editable: true, line: 1 }, Interval: { value: 0.5, editable: false, raw: '1 / 2', line: 1 } } },
  { key: 'Bow', line: 2, cells: { Attack: { value: 4, editable: true, line: 2 }, Interval: { value: 2, editable: true, line: 2 } } },
];

test('edits, formulas, where filtering and outdated marker', () => {
  const table = evaluateTable(source, rows, { Tank: { Attack: { from: 14, to: 20 } } });
  assert.equal(table.rows[0].cells.Attack.value, 20);
  assert.equal(table.rows[0].cells.Attack.outdated, true);
  assert.equal(table.rows[0].cells.dps.value, 40);
  assert.equal(table.rows[0].cells.double.value, 80);
  assert.equal(table.rows[1].cells.double.value, 4);
  assert.equal(evaluateTable({ ...source, where: 'Attack > 10' }, rows).rows.length, 1);
});

test('calculated column cycles report a problem', () => {
  const columns = [{ id: 'a', formula: 'b + 1', label: 'A' }, { id: 'b', formula: 'a + 1', label: 'B' }];
  const order = formulaOrder(columns);
  assert.ok(order.circular.length);
  assert.match(evaluateTable({ ...source, columns }, rows).error, /depends on itself/);
});

test('charts, tables, stats and source scopes evaluate the same rows', () => {
  const scope = pageScope({ filters: [], data: [], blocks: [] }, { cards: [{ Attack: 2 }, { Attack: 4 }] }, {});
  assert.deepEqual(chartData({ id: 'chart', type: 'chart', chart: 'bar', rows: 'cards', x: 'Attack', series: [{ label: 'Attack', y: 'Attack * 2' }] }, scope).points.map(point => point.values[0]), [4, 8]);
  assert.deepEqual(tableData({ id: 'table', type: 'table', rows: 'cards', columns: [{ label: 'Attack', value: 'Attack' }] }, scope).rows, [[2], [4]]);
  assert.equal(statData({ label: 'Total', value: 'sum(cards, Attack)' }, scope).value, 6);
});

test('hostile prototype-named columns stay ordinary data', () => {
  const cell = { value: 8, editable: true, line: 1 };
  const row = { key: 'A', line: 1, cells: Object.assign(Object.create(null), { __proto__: cell, constructor: cell }) };
  Object.defineProperty(row.cells, '__proto__', { value: cell, enumerable: true });
  const table = evaluateTable({ ...source, where: undefined, columns: [{ id: '__proto__', field: '__proto__', label: 'Proto' }, { id: 'constructor', field: 'constructor', label: 'Ctor' }] }, [row]);
  assert.equal(table.rows[0].cells.__proto__.value, 8);
  assert.equal(table.rows[0].cells.constructor.value, 8);
  assert.equal(table.rows[0].values.__proto__, 8);
});
