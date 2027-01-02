import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { applyChanges, emptyPicture, newLayer, readPicture } from '../dist/creatives/picture.mjs';

const place = { x: 50, y: 50, width: 100, height: 20, rotation: 0, flip: false };
const words = { type: 'text', text: 'Boss', font: 'Arial', bold: true, size: 20, color: '#ffffff', file: 'layers/a.png', width: 100, height: 20 };
const user = at => ({ by: 'user', at });
const agent = (at, extra = {}) => ({ by: 'agent', at, ...extra });

const withLayer = () => applyChanges(emptyPicture(), [{ do: 'add', layer: newLayer('l', 'Title', words, place) }], agent(1));
const move = x => ({ do: 'set', layer: 'l', values: { placement: { x } } });

test('a value the user set stays until a later note asks for it', () => {
  const picture = applyChanges(withLayer(), [move(10)], user(5));
  assert.equal(picture.layers[0].yours.placement, 5);
  assert.throws(() => applyChanges(picture, [move(90)], agent(9)), /by hand/);
  assert.throws(() => applyChanges(picture, [move(90)], agent(9, { replaceYours: true, noteAt: 4 })), /by hand/);
  assert.throws(() => applyChanges(picture, [move(90)], agent(9, { noteAt: 8 })), /by hand/);
  const replaced = applyChanges(picture, [move(90)], agent(9, { replaceYours: true, noteAt: 8 }));
  assert.equal(replaced.layers[0].placement.x, 90);
  assert.equal(replaced.layers[0].yours.placement, undefined);
});

test('a refused batch changes nothing', () => {
  const picture = applyChanges(withLayer(), [move(10)], user(5));
  const before = structuredClone(picture);
  assert.throws(() => applyChanges(picture, [{ do: 'set', layer: 'l', values: { opacity: 0.2 } }, move(90)], agent(9)));
  assert.deepEqual(picture, before);
});

test('what the user deleted is not brought back without a later note', () => {
  const picture = applyChanges(withLayer(), [{ do: 'remove', layer: 'l' }], user(5));
  assert.deepEqual(picture.deleted, [{ name: 'Title', at: 5 }]);
  const again = { do: 'add', layer: newLayer('m', 'title', words, place) };
  assert.throws(() => applyChanges(picture, [again], agent(9)), /deleted/);
  assert.equal(applyChanges(picture, [again], agent(9, { replaceYours: true, noteAt: 8 })).layers.length, 1);
});

test('new text keeps the scale it is shown at', () => {
  const doubled = applyChanges(withLayer(), [{ do: 'set', layer: 'l', values: { placement: { width: 200, height: 40 } } }], user(2));
  const longer = { ...words, text: 'Boss fight', width: 250, height: 20, file: 'layers/b.png' };
  const { placement } = applyChanges(doubled, [{ do: 'content', layer: 'l', content: longer }], user(3)).layers[0];
  assert.deepEqual([placement.width, placement.height], [500, 40]);
});

test('damaged data is read as far as it can be', () => {
  assert.equal(readPicture(undefined), undefined);
  assert.equal(readPicture({ layers: 'no' }), undefined);
  const good = withLayer().layers[0];
  const read = readPicture({
    layers: [null, { id: 'x' }, { ...good, effects: [{ id: 'e', type: 'nope' }, { id: 'f', type: 'glow' }], yours: { name: 'soon', hidden: 3 } }, good],
    effects: 'none',
    deleted: [{ name: 'Old', at: 2 }, { name: 4 }],
  });
  assert.deepEqual(read.layers.map(layer => layer.id), ['l']);
  assert.deepEqual(read.layers[0].effects.map(effect => effect.type), ['glow']);
  assert.deepEqual(read.layers[0].yours, { hidden: 3 });
  assert.deepEqual(read.effects, []);
  assert.deepEqual(read.deleted, [{ name: 'Old', at: 2 }]);
});
