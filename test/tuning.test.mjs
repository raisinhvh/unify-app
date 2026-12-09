import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as tuningModule from '../dist/unify/tuning.mjs';

// Built by `npm run build:test` like the other engine modules under test.
async function tuning() {
  const make = controls => tuningModule.normalisePanel({ title: 'Feel', controls }, 'tuning-test', '/tmp/tuning.json');
  return { ...tuningModule, make };
}

test('tuning validates and normalises numeric, colour and dropdown controls', async () => {
  const { make, panelValues } = await tuning();
  const panel = make([
    { id: 'speed', label: 'Speed', type: 'slider', min: 0, max: 10, step: 2, value: 13 },
    { id: 'colour', label: 'Colour', type: 'color', value: '#FaB' },
    { id: 'mode', label: 'Mode', type: 'dropdown', value: 'a', options: ['a', { value: 'b', label: 'Bee' }] },
  ]);
  assert.deepEqual(panelValues(panel), { speed: 10, colour: '#ffaabb', mode: 'a' });
  assert.equal(panel.controls[2].options[1].label, 'Bee');
  assert.throws(() => make([{ id: 'bad-id', label: 'Bad', type: 'text', value: '' }]), /bad-id/);
  assert.throws(() => make([{ id: 'x', label: 'X', type: 'slider', min: 2, max: 2, value: 2 }]), /x/);
});

test('tuning placeholders substitute exact raw values and nested literals', async () => {
  const { substituteArguments } = await tuning();
  const values = { speed: 12.5, on: true, color: '#abcabc' };
  assert.deepEqual(substituteArguments({ a: '{{speed}}', b: ['x={{color}}', '{{values}}', '{{on}}'] }, values),
    { a: 12.5, b: ['x="#abcabc"', values, true] });
});

test('Keep prompt lists changed controls or requests no edits', async () => {
  const { make, keepPrompt } = await tuning();
  const panel = make([{ id: 'x', label: 'X', type: 'number', value: 2 }]);
  assert.match(keepPrompt(panel), /No controls changed.*Make no source edits/);
  panel.controls[0].value = 3;
  assert.match(keepPrompt(panel), /Changed controls: x/);
});

test('applier serialises updates and keeps only latest pending', async () => {
  const { LatestWinsApplier } = await tuning();
  const seen = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const applier = new LatestWinsApplier(async value => { seen.push(value); if (value === 1) await gate; });
  applier.push(1);
  applier.push(2);
  applier.push(3);
  assert.deepEqual(seen, [1]);
  release();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(seen, [1, 3]);
});
