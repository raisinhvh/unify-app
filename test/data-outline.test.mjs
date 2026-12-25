/** What agents see of a page's data in read_interfaces. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outlineData, outlineRows } from '../dist/unify/dataOutline.mjs';
import { parseTable } from '../dist/unify/tableSource.mjs';

test('workflow outputs: field names, list lengths, the different texts of a field', () => {
  const text = outlineData({
    metrics: [
      { metric: 'DailyActiveUsers', daily: [['2026-12-01', 5200], ['2026-12-02', 5300]] },
      { metric: 'AverageSessionLength', daily: [], label: 'Session' },
    ],
  });
  assert.equal(text, '{ metrics: list of 2: { metric: "DailyActiveUsers" | "AverageSessionLength", '
    + 'daily: list of 2: ["2026-12-01", 5200], label: "Session" } }');
  assert.equal(outlineData({}), '{  }');
  assert.equal(outlineData(null), 'null');
});

test('huge and deep data stays short', () => {
  let deep = 1;
  for (let depth = 0; depth < 500; depth++) {
    deep = { deep };
  }
  assert.ok(outlineData(deep).length < 200);
  const wide = Object.fromEntries(Array.from({ length: 5000 }, (_, index) => [`field${index}`, 'x'.repeat(500)]));
  assert.ok(outlineData(wide).length <= 4001);
});

test('tables: row keys, fields of every row, read-only marks', () => {
  const rows = parseTable('return { Tank = { Attack = 5, Interval = 1 / 4 }, Jeep = { Speed = 3 } }', 'luau', '');
  assert.equal(outlineRows(rows), '2 rows (Tank, Jeep) with fields Attack: 5, Interval: 0.25 (read-only), Speed: 3');
});
