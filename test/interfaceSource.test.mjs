import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInterfaceSource, patchInterfaceValues, patchInterfaceLayout, interfaceTypesSource, INTERFACE_FORMAT_HELP } from '../dist/unify/interfaceSource.mjs';

const source = `import type { UnifyInterface } from "./unify"
export default {
  title: "Data test mode", file: "settings.luau",
  controls: [
    { id: "Enabled", type: "checkbox", label: "Test mode", value: true, default: true },
    { id: "Selected", type: "dropdown", label: "Layout", options: ["Unlimited", "Rich"], value: "Unlimited", default: "Unlimited" },
  ],
} satisfies UnifyInterface`;

test('example parses cleanly and declarations describe the interface', () => {
  const parsed = parseInterfaceSource(source);
  assert.deepEqual(parsed.issues, []);
  assert.equal(parsed.controls.length, 2);
  assert.equal(parsed.controls[0].control.initial, true);
  assert.equal(parsed.controls[0].hasDefault, true);
  assert.match(interfaceTypesSource(), /export interface UnifyInterface/);
  assert.match(INTERFACE_FORMAT_HELP, /read_interfaces/);
});

test('broken controls and syntax errors remain isolated', () => {
  const bad = source.replace('type: "checkbox"', 'type: "mystery"');
  assert.deepEqual(parseInterfaceSource(bad).controls.map(item => item.control.id), ['Selected']);
  assert.deepEqual(parseInterfaceSource(bad).brokenControlIds, ['Enabled']);
  const syntax = source.replace('value: true, default:', 'value: true stray, default:');
  assert.deepEqual(parseInterfaceSource(syntax).controls.map(item => item.control.id), ['Selected']);
  assert.equal(parseInterfaceSource(syntax).fatal, false);
});

test('invalid values repair, unknown keys warn, duplicate ids error and missing title is fatal', () => {
  const numeric = source.replace('type: "checkbox", label: "Test mode", value: true', 'type: "slider", label: "Test mode", min: 0, max: 10, step: 2, value: 15').replace('default: true', 'default: 4');
  assert.equal(parseInterfaceSource(numeric).controls[0].control.value, 10);
  assert.ok(parseInterfaceSource(numeric).issues.some(issue => issue.severity === 'warning'));
  const dropdown = source.replace('value: "Unlimited"', 'value: "Unknown"');
  assert.equal(parseInterfaceSource(dropdown).controls[1].control.value, 'Unlimited');
  assert.ok(parseInterfaceSource(source.replace('title:', 'mystery: 5, title:')).issues.some(issue => /Unknown/.test(issue.message)));
  assert.ok(parseInterfaceSource(source.replace('id: "Selected"', 'id: "Enabled"')).issues.some(issue => /Duplicate/.test(issue.message)));
  assert.equal(parseInterfaceSource(source.replace('title: "Data test mode",', '')).fatal, true);
});

test('calls are never evaluated', () => {
  globalThis.interfaceSourceTrap = () => { throw new Error('EXECUTED'); };
  try {
    const parsed = parseInterfaceSource(source.replace('value: true', 'value: globalThis.interfaceSourceTrap()'));
    assert.equal(parsed.controls.length, 1);
    assert.deepEqual(parsed.brokenControlIds, ['Enabled']);
    assert.ok(parsed.issues.length);
  } finally { delete globalThis.interfaceSourceTrap; }
});

test('patch changes just literals, retains comments and CRLF, and inserts missing values', () => {
  const crlf = source.replace('value: true', 'value: true /* retained */').replaceAll('\n', '\r\n');
  assert.equal(patchInterfaceValues(crlf, { Enabled: false }), crlf.replace('value: true', 'value: false'));
  const missing = source.replace('{ id: "Enabled", type: "checkbox", label: "Test mode", value: true, default: true },', '{\n      id: "Enabled",\n      type: "checkbox", label: "Test mode", default: true,\n    },');
  const patched = patchInterfaceValues(missing, { Enabled: false });
  assert.equal(parseInterfaceSource(patched).controls[0].control.value, false);
  assert.match(patched, /value: false,/);
  assert.throws(() => patchInterfaceValues(source, { Unknown: true }), /Unknown/);
});

const statistics = `export default {
  title: "Live game",
  filters: [{ id: "range", type: "dateRange", label: "Period", options: [7, 14, 28, 90], value: "28d" }],
  data: [{ id: "overview", type: "workflow", workflow: "roblox/analytics", inputs: { report: "overview", days: "{{range.days}}", end_date: "{{range.end}}" }, refresh: "open", every: 60 }],
  blocks: [
    { id: "summary", type: "stats", items: [{ label: "Daily players", value: "last(find(overview.data.metrics, metric == 'DailyActiveUsers').daily)[1]", trend: "map(find(overview.data.metrics, metric == 'DailyActiveUsers').daily, row[1])", format: "compact" }] },
    { id: "players", type: "chart", title: "Daily players", chart: "line", rows: "find(overview.data.metrics, metric == 'DailyActiveUsers').daily", x: "row[0]", series: [{ label: "Players", y: "row[1]" }], layout: { x: 0, y: 3, w: 6, h: 7 } },
  ],
}`;
const balance = `export default {
  title: "Unit balance",
  data: [{ id: "cards", type: "table", file: "src/Shared/CardService/Data/CardData.luau", path: "Cards", where: "Attack != null", columns: [
    { id: "Class", field: "Class", label: "Class", readOnly: true },
    { id: "Cost", field: "Cost", label: "Cost", min: 0, step: 5 },
    { id: "Attack", field: "Attack", label: "Attack", min: 0 },
    { id: "AttackInterval", field: "AttackInterval", label: "Interval", unit: "s", min: 0.05, step: 0.05 },
    { id: "Health", field: "Health", label: "Health", min: 1 },
    { id: "vsInfantry", field: "DamageMultipliers.Infantry", label: "Infantry", group: "Damage" },
    { id: "dps", formula: "Attack / AttackInterval", label: "DPS", digits: 1 },
    { id: "hpPerCost", formula: "Health / Cost", label: "HP per cost", digits: 1 },
  ] }],
  blocks: [
    { id: "sheet", type: "grid", source: "cards", groupBy: "Class" },
    { id: "value", type: "chart", title: "Cost against damage", chart: "scatter", rows: "cards", x: "Cost", series: [{ label: "DPS", y: "dps" }], label: "key", group: "Class" },
  ],
}`;

test('both page contract examples parse with no value file or issues', () => {
  for (const text of [statistics, balance]) {
    const parsed = parseInterfaceSource(text);
    assert.equal(parsed.fatal, false);
    assert.equal(parsed.file, undefined);
    assert.deepEqual(parsed.issues, []);
    assert.equal(parsed.page.blocks.length, 2);
  }
  assert.match(interfaceTypesSource(), /interface GridBlock/);
  assert.match(INTERFACE_FORMAT_HELP, /Balance:/);
});

test('bad filters, sources, blocks, columns, stats and series are isolated with owners and lines', () => {
  const broken = statistics.replace('options: [7, 14, 28, 90]', 'options: [7, 0, 28, 90]')
    .replace('refresh: "open"', 'refresh: "unknown"')
    .replace('value: "last(', 'value: "last((')
    .replace('y: "row[1]"', 'y: "row[1] +"');
  const result = parseInterfaceSource(broken);
  assert.ok(result.issues.some(issue => issue.filterId === 'range' && issue.line === 3));
  assert.ok(result.issues.some(issue => issue.sourceId === 'overview' && issue.line === 4));
  assert.ok(result.issues.some(issue => issue.blockId === 'summary' && issue.line === 6));
  assert.ok(result.issues.some(issue => issue.blockId === 'players' && issue.line === 7));
  assert.equal(result.page.blocks.length, 2);
  const badColumn = parseInterfaceSource(balance.replace('formula: "Attack / AttackInterval"', 'formula: "Attack /"'));
  assert.equal(badColumn.page.sources[0].columns.length, 7);
  assert.equal(badColumn.issues[0].sourceId, 'cards');
  const badGrid = parseInterfaceSource(balance.replace('source: "cards"', 'source: "missing"'));
  assert.ok(badGrid.issues.some(issue => issue.blockId === 'sheet'));
  assert.equal(badGrid.page.blocks.length, 1);
  const missingFilter = parseInterfaceSource(statistics.replace('{{range.days}}', '{{unknown.days}}'));
  assert.ok(missingFilter.issues.some(issue => issue.sourceId === 'overview'));
  const missingRows = parseInterfaceSource(balance.replace('rows: "cards"', 'rows: "missing"'));
  assert.ok(missingRows.issues.some(issue => issue.blockId === 'value'));
  const chosenColumns = parseInterfaceSource(balance.replace('source: "cards", groupBy:', 'source: "cards", columns: ["Attack", "Cost"], groupBy:'));
  assert.deepEqual(chosenColumns.page.blocks[0].columns, ['Attack', 'Cost']);
  const unknownControl = parseInterfaceSource(source.replace('file: "settings.luau",', 'file: "settings.luau", blocks: [{ id: "switches", type: "controls", controls: ["Gone"] }],'));
  assert.ok(unknownControl.issues.some(issue => issue.blockId === 'switches'));
});

test('layout changes only layout, preserving comments, trailing commas and CRLF', () => {
  const text = balance.replace('source: "cards", groupBy:', 'source: "cards", /* keep */ groupBy:')
    .replace('groupBy: "Class" }', 'groupBy: "Class", }').replaceAll('\n', '\r\n');
  const patched = patchInterfaceLayout(text, { sheet: { x: 0, y: 2, w: 12 }, value: { x: 6, y: 1, w: 6, h: 8 } });
  assert.match(patched, /\/\* keep \*\//);
  assert.match(patched, /\r\n/);
  assert.deepEqual(parseInterfaceSource(patched).page.blocks.map(block => block.layout), [{ x: 0, y: 2, w: 12 }, { x: 6, y: 1, w: 6, h: 8 }]);
  const again = patchInterfaceLayout(patched, { sheet: { x: 3, y: 5, w: 9 } });
  assert.deepEqual(parseInterfaceSource(again).page.blocks[0].layout, { x: 3, y: 5, w: 9 });
  const annotated = statistics.replace('layout: {', 'layout: { /* keep inside */');
  const moved = patchInterfaceLayout(annotated, { players: { x: 1, y: 4, w: 6, h: 9 } });
  assert.match(moved, /\/\* keep inside \*\//);
  assert.match(moved, /x: 1, y: 4, w: 6, h: 9/);
  assert.throws(() => patchInterfaceLayout(balance, { sheet: { x: 11, y: 0, w: 4 } }), /Invalid layout/);
  const automatic = parseInterfaceSource(source.replace('file: "settings.luau",', 'file: "settings.luau", blocks: [],'));
  assert.equal(automatic.page.blocks[0].id, 'controls');
  const inserted = patchInterfaceLayout(source.replace('file: "settings.luau",', 'file: "settings.luau", blocks: [],'), { controls: { x: 0, y: 0, w: 12 } });
  assert.deepEqual(parseInterfaceSource(inserted).page.blocks[0].layout, { x: 0, y: 0, w: 12 });
  const mixed = source.replace('file: "settings.luau",', 'file: "settings.luau", blocks: [{ id: "note", type: "text", text: "Note" }],');
  const expanded = patchInterfaceLayout(mixed, { controls: { x: 0, y: 0, w: 12 } });
  assert.deepEqual(parseInterfaceSource(expanded).page.blocks.map(block => block.id), ['controls', 'note']);
});

test('hostile page literals remain data-only and bounded', () => {
  const dangerous = balance.replace('path: "Cards"', 'path: globalThis.trap()');
  assert.equal(parseInterfaceSource(dangerous).page.sources.length, 0);
  for (const unsafe of ['{ __proto__: { hacked: true } }', '{ ...globalThis }', '{ a: globalThis.trap() }']) {
    assert.equal(parseInterfaceSource(statistics.replace('inputs: { report: "overview", days: "{{range.days}}", end_date: "{{range.end}}" }', `inputs: ${unsafe}`)).page.sources.length, 0);
  }
  const deep = `${'{ a: '.repeat(60)}true${' }'.repeat(60)}`;
  assert.equal(parseInterfaceSource(statistics.replace('inputs: { report: "overview", days: "{{range.days}}", end_date: "{{range.end}}" }', `inputs: ${deep}`)).page.sources.length, 0);
  for (const unsafe of ['__proto__', 'constructor', 'prototype']) {
    assert.ok(parseInterfaceSource(balance.replace('id: "cards"', `id: "${unsafe}"`)).issues.some(issue => issue.sourceId === unsafe));
    assert.ok(parseInterfaceSource(balance.replace('id: "sheet"', `id: "${unsafe}"`)).issues.some(issue => issue.blockId === unsafe));
    assert.ok(parseInterfaceSource(balance.replace('id: "Cost"', `id: "${unsafe}"`)).issues.some(issue => issue.sourceId === 'cards'));
    assert.ok(parseInterfaceSource(statistics.replace('id: "range"', `id: "${unsafe}"`)).issues.some(issue => issue.filterId === unsafe));
  }
});

test('page limits, duplicate ids and optional parts stay local', () => {
  const select = `export default { title: "Select", filters: [
    { id: "region", type: "select", label: "Region", options: [{ value: "na", label: "North America" }], value: "na" },
  ], data: [{ id: "report", type: "workflow", workflow: "summary", inputs: { region: "{{region}}" }, every: 1 }],
  blocks: [{ id: "heading", type: "text", text: "Hello" }] }`;
  const result = parseInterfaceSource(select);
  assert.equal(result.page.filters[0].value, 'na');
  assert.equal(result.page.sources[0].every, 5);
  assert.ok(result.issues.some(issue => issue.sourceId === 'report' && issue.severity === 'warning'));
  const noBlocks = parseInterfaceSource('export default { title: "Switches", file: "settings.json", controls: [{ id: "On", type: "checkbox", label: "On", value: true }], filters: [] }');
  assert.equal(noBlocks.page, undefined);
  assert.ok(noBlocks.issues.some(issue => issue.severity === 'warning' && /needs blocks/.test(issue.message)));
  const filters = Array.from({ length: 10 }, (_, index) => `{ id: "filter${index}", type: "dateRange", label: "Range", options: [7], value: "7d" }`).join(',');
  const limited = parseInterfaceSource(`export default { title: "Many", filters: [${filters}], blocks: [] }`);
  assert.equal(limited.page.filters.length, 8);
  assert.ok(limited.issues.some(issue => issue.filterId === 'filter8' && issue.severity === 'error'));
});
