/** Offset-preserving game table parsing and patching, against built engine modules. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTable, patchTable } from '../dist/unify/tableSource.mjs';

const luau = '\ufeff-- { comment }\r\nlocal Cards: { [string]: Card } = table.freeze({\r\n' +
  '  Tank = { Attack = -1_000, Interval = 1 / 6, Class = \'warrior\', Ready = true, Splash = { Radius = 2.5, MinFactor = 0.5 }, Notes = {"x", "y"} }, -- tail\r\n' +
  '  ["Bow"] = { Attack = 0x10, Name = "A\\nB", Flag = false, Long = [=[{ -- }]=], Bad.Field = 4 },\r\n' +
  '  { Attack = 1e2, Name = "Third", Ready = true },\r\n' +
  '})\r\nlocal NewPlayerCards: { string } = { "Bow" }\r\nreturn Cards\r\n';

test('typed wrapped table, all row keys, nested cells and read-only expressions', () => {
  const rows = parseTable(luau, 'luau', 'Cards');
  assert.deepEqual(rows.map(row => row.key), ['Tank', 'Bow', '1']);
  assert.equal(rows[0].cells.Attack.value, -1000);
  assert.equal(rows[0].cells.Interval.value, 1 / 6);
  assert.equal(rows[0].cells.Interval.editable, false);
  assert.equal(rows[0].cells.Interval.raw, '1 / 6');
  assert.equal(parseTable('return { A = { Interval = 1_000 / 2e2 } }', 'luau', '')[0].cells.Interval.value, 5);
  assert.equal(rows[0].cells['Splash.Radius'].value, 2.5);
  assert.equal(rows[0].cells.Notes.editable, false);
  assert.equal(rows[1].cells.Attack.value, 16);
  assert.equal(rows[1].cells.Name.value, 'A\nB');
  assert.equal(rows[1].cells.Long.editable, false);
  assert.equal(rows[2].cells.Attack.value, 100);
  assert.equal(parseTable('return { A = { N = 1 } }', 'luau', '')[0].cells.N.value, 1);
  assert.equal(parseTable('Config.Units = { A = { N = 1 } }', 'luau', 'Config.Units')[0].cells.N.value, 1);
  assert.equal(parseTable('Config = { Units = { A = { N = 1 } } }', 'luau', 'Config.Units')[0].cells.N.value, 1);
  assert.equal(parseTable('Cards = { A = { Fraction = 0x1.8p2, Budget = 2_000e-2 } }', 'luau', 'Cards')[0].cells.Fraction.value, 6);
  assert.equal(parseTable('Cards = { A = { Fraction = 0x1.8p2, Budget = 2_000e-2 } }', 'luau', 'Cards')[0].cells.Budget.value, 20);
  assert.equal(parseTable('return { A = { Name = "\\u{1F600}" } }', 'luau', '')[0].cells.Name.value, '😀');
});

test('patches only literals and keeps BOM, CRLF, tabs, trailing commas and quote style', () => {
  const writes = [
    { row: 'Tank', field: 'Attack', value: -12 },
    { row: 'Tank', field: 'Splash.Radius', value: 3.5 },
    { row: 'Bow', field: 'Name', value: 'can\'t\nstop' },
    { row: '1', field: 'Ready', value: false },
  ];
  const output = patchTable(luau, 'luau', 'Cards', writes);
  assert.equal(output, luau.replace('-1_000', '-12').replace('Radius = 2.5', 'Radius = 3.5').replace('Name = "A\\nB"', 'Name = "can\'t\\nstop"').replace('Ready = true },', 'Ready = false },'));
  assert.equal(patchTable('return { A = { Label = \'old\' } }', 'luau', '', [{ row: 'A', field: 'Label', value: "new'\\\n" }]), "return { A = { Label = 'new\\'\\\\\\n' } }");
});

test('notes belong to fields and comments containing braces cannot affect parsing', () => {
  const data = 'local Cards = {\n A = { X = 4 -- heavy { braces }\n , Y = 5, -- after comma\n Z = 6 }, -- row comment\n B = { X = 7 }\n}\n';
  const rows = parseTable(data, 'luau', 'Cards');
  assert.equal(rows[0].cells.X.note, 'heavy { braces }');
  assert.equal(rows[0].cells.Y.note, 'after comma');
  assert.equal(rows[1].cells.X.note, undefined);
  assert.equal(patchTable(data, 'luau', 'Cards', [{ row: 'B', field: 'X', value: 8 }]), data.replace('X = 7', 'X = 8'));
  const inline = parseTable('return { A = { X = 1, Y = 2 -- y only\n } }', 'luau', '')[0].cells;
  assert.equal(inline.X.note, undefined);
  assert.equal(inline.Y.note, 'y only');
});

test('missing tables, duplicate rows or fields, types, nonfinite and read-only refuse edits', () => {
  assert.throws(() => parseTable('return {}', 'luau', 'Cards'), /no table called Cards/);
  assert.throws(() => patchTable('local C = { A = { X = 1 }, A = { X = 2 } }', 'luau', 'C', [{ row: 'A', field: 'X', value: 2 }]), /twice/);
  assert.throws(() => patchTable('local C = { A = { X = 1, X = 2 } }', 'luau', 'C', [{ row: 'A', field: 'X', value: 2 }]), /twice/);
  assert.throws(() => patchTable(luau, 'luau', 'Cards', [{ row: 'Tank', field: 'Interval', value: 1 }]), /read-only/);
  assert.throws(() => patchTable(luau, 'luau', 'Cards', [{ row: 'Tank', field: 'Attack', value: '2' }]), /needs a number/);
  assert.throws(() => patchTable(luau, 'luau', 'Cards', [{ row: 'Tank', field: 'Attack', value: Infinity }]), /finite/);
  assert.throws(() => patchTable(luau, 'luau', 'Cards', [{ row: 'Tank', field: 'Missing', value: 4 }]), /not found/);
  const dotted = 'return { A = { ["A.B"] = 5 } }';
  assert.equal(parseTable(dotted, 'luau', '')[0].cells['A.B'].editable, false);
  assert.throws(() => patchTable(dotted, 'luau', '', [{ row: 'A', field: 'A.B', value: 6 }]), /read-only/);
  const nested = 'return { A = { ' + 'X = { '.repeat(70) + 'N = 1' + ' }'.repeat(70) + ' } }';
  assert.throws(() => parseTable(nested, 'luau', ''), /nested too deeply/);
});

test('JSON retains indentation and format while selecting an object or array path', () => {
  const source = '\ufeff{\r\n\t"Units": { "Tank": { "Attack": 3.0, "Splash": { "Radius": 2 }, "Flags": [true, false] }, "Bow": { "Attack": -5 } },\r\n\t"Other": 1\r\n}\r\n';
  const rows = parseTable(source, 'json', 'Units');
  assert.equal(rows[0].cells.Attack.value, 3);
  assert.equal(rows[0].cells.Flags.editable, false);
  assert.equal(patchTable(source, 'json', 'Units', [{ row: 'Tank', field: 'Attack', value: 4 }, { row: 'Tank', field: 'Splash.Radius', value: 3 }]), source.replace('"Attack": 3.0', '"Attack": 4').replace('"Radius": 2', '"Radius": 3'));
  assert.equal(parseTable('{"items":[{"A":1},{"A":2}]}', 'json', 'items')[1].key, '2');
  assert.throws(() => parseTable('{broken', 'json', ''), /syntax/);
  assert.throws(() => patchTable('{"R":{"A":1,"A":2}}', 'json', '', [{ row: 'R', field: 'A', value: 3 }]), /twice/);
});

test('prototype-named fields cannot mutate rows and remain writable', () => {
  const json = '{"R":{"__proto__":1,"constructor":2}}';
  const row = parseTable(json, 'json', '')[0];
  assert.equal(Object.getPrototypeOf(row.cells), Object.prototype);
  assert.equal(row.cells.__proto__.value, 1);
  assert.equal(patchTable(json, 'json', '', [{ row: 'R', field: '__proto__', value: 3 }]), '{"R":{"__proto__":3,"constructor":2}}');
});

test('variables named like object methods are not brackets', () => {
  const source = 'local constructor = f[toString]\nreturn { A = { constructor = 1 } }';
  assert.equal(parseTable(source, 'luau', '')[0].cells.constructor.value, 1);
});

test('real module shapes: other wrappers, returned names, backtick strings, resets, computed and dotted keys', () => {
  const source = [
    "local Freeze = require(script.Parent.Freeze)",
    "local label = `Can't {Freeze and \"}\" or `x{1}`} stop {`",
    "local Units = Freeze.deep({",
    "\t[\"Mk. II Tank\"] = { Attack = 5, Name = `it's {1}`, Levels = { { Cost = 10 }, { Cost = 20 } } },",
    "\t[Class.Jeep] = { Attack = 3, Multipliers = { [Class.Tank] = 2 } },",
    "})",
    "local function reset()",
    "\tUnits = {}",
    "\treturn 1",
    "end",
    "return table.freeze(Units)",
    "",
  ].join('\n').replace(' stop {`', ' stop`');
  for (const path of ['Units', '']) {
    const rows = parseTable(source, 'luau', path);
    assert.deepEqual(rows.map(row => row.key), ['Mk. II Tank', 'Class.Jeep']);
    assert.equal(rows[0].cells.Attack.editable, true);
    assert.equal(rows[0].cells.Name.editable, false);
    assert.equal(rows[0].cells['Levels.2.Cost'].value, 20);
    assert.equal(rows[1].cells['Multipliers.Class.Tank'].editable, false);
  }
  const written = patchTable(source, 'luau', 'Units', [
    { row: 'Mk. II Tank', field: 'Levels.2.Cost', value: 25 },
    { row: 'Class.Jeep', field: 'Attack', value: 4 },
  ]);
  assert.equal(written, source.replace('Cost = 20', 'Cost = 25').replace('Attack = 3', 'Attack = 4'));
  assert.equal(parseTable('{"R":{"Levels":[{"Cost":1},{"Cost":2}]}}', 'json', '')[0].cells['Levels.2.Cost'].value, 2);
  assert.equal(parseTable('local A = {}\nA = { X = { N = 1 } }', 'luau', 'A').length, 1);
  assert.throws(() => parseTable('return 5', 'luau', ''), /does not return a table/);
});
