import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderValueFile, checkValueFileType } from '../dist/unify/valueFiles.mjs';
import { checkInterfaceId, INTERFACE_TOOLS } from '../dist/unify/interfaces.mjs';
import { parseInterfaceSource, patchInterfaceValues, interfaceTypesSource } from '../dist/unify/interfaceSource.mjs';

const source = `export default { title: "Test", file: "settings.json", controls: [
  { id: "enabled", type: "checkbox", label: "Enabled", value: true, default: false },
  { id: "speed", type: "slider", label: "Speed", min: 0, max: 10, value: 2 },
] }`;

test('supported value formats and path suffix validation', () => {
  const values = { enabled: true, speed: 2.5, label: 'é"\\\n\r\t\x01' };
  assert.equal(renderValueFile('x.json', 'Test', values), JSON.stringify(values, null, 2) + '\n');
  for (const extension of ['lua', 'luau']) {
    const text = renderValueFile(`x.${extension}`, 'Test', values);
    assert.match(text, /return \{/);
    assert.match(text, /enabled = true,/);
  }
  for (const extension of ['js', 'mjs', 'ts']) assert.match(renderValueFile(`x.${extension}`, 'Test', values), /export default \{/);
  assert.match(renderValueFile('x.cjs', 'Test', values), /module\.exports = \{/);
  assert.throws(() => checkValueFileType('x.txt'), /Unsupported value file type/);
  assert.throws(() => checkInterfaceId('Bad_Name'), /slug/);
  assert.doesNotThrow(() => checkInterfaceId('test-mode'));
});

test('data-only source patches just one value and supplies editor types', () => {
  const parsed = parseInterfaceSource(source);
  assert.equal(parsed.fatal, false);
  assert.equal(parsed.controls.length, 2);
  const updated = patchInterfaceValues(source, { enabled: false });
  assert.match(updated, /value: false, default: false/);
  assert.equal(parseInterfaceSource(updated).controls[0].control.value, false);
  assert.match(interfaceTypesSource(), /UnifyInterface/);
});

test('a page without controls needs no generated value file', () => {
  const parsed = parseInterfaceSource('export default { title: "Stats", blocks: [{ id: "help", type: "text", text: "Hello" }] }');
  assert.equal(parsed.fatal, false);
  assert.equal(parsed.file, undefined);
  assert.equal(parsed.controls.length, 0);
  assert.equal(parsed.page.blocks[0].type, 'text');
  assert.deepEqual(parsed.issues, []);
  assert.ok(INTERFACE_TOOLS[0].inputSchema.properties.format);
});
