import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInterfaceSource, patchInterfaceValues, interfaceTypesSource, INTERFACE_FORMAT_HELP } from '../dist/unify/interfaceSource.mjs';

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
