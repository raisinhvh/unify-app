/** Places of interface page blocks: src/renderer/screens/interfaces/page/placement.ts. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

async function load(file) {
  const result = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: [file],
    bundle: true,
    write: false,
    format: 'esm',
    alias: { '@engine': fileURLToPath(new URL('../src/engine', import.meta.url)) },
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}

const {
  arrangeBlock,
  changedLayouts,
  columnsFor,
  mergeLayouts,
  moveByKey,
  placeBlocks,
  resizeByKey,
  rowsForHeight,
  settleLayouts,
} = await load('src/renderer/screens/interfaces/page/placement.ts');

const chart = (id, layout) => ({ id, type: 'chart', layout });
const text = (id, contentRows, layout) => ({ id, type: 'text', contentRows, layout });
const places = placed => Object.fromEntries(placed.map(({ id, x, y, w, h }) => [id, [x, y, w, h]]));
const find = (placed, id) => placed.find(block => block.id === id);

function assertTidy(placed, columns = 12) {
  for (const block of placed) {
    assert.ok(block.x >= 0 && block.x + block.w <= columns, `${block.id} is inside the page`);
    const above = placed.filter(other => (
      other.id !== block.id
      && other.x < block.x + block.w
      && block.x < other.x + other.w
      && other.y <= block.y
    ));
    assert.ok(above.every(other => other.y + other.h <= block.y), `${block.id} overlaps nothing`);
    assert.ok(block.y === 0 || above.some(other => other.y + other.h === block.y), `${block.id} has no gap above`);
  }
}

test('blocks without a layout go beside the previous one when they fit, else below', () => {
  const placed = placeBlocks([text('intro', 2), chart('a'), chart('b'), chart('c')], 12);
  assert.deepEqual(places(placed), {
    intro: [0, 0, 12, 2],
    a: [0, 2, 6, 7],
    b: [6, 2, 6, 7],
    c: [0, 9, 6, 7],
  });
});

test('gaps close upwards, overlaps open downwards, blocks stay inside the page', () => {
  const placed = placeBlocks([
    chart('a', { x: 0, y: 5, w: 6, h: 4 }),
    chart('b', { x: 3, y: 6, w: 6, h: 4 }),
    chart('c', { x: 10, y: 0, w: 6, h: 4 }),
  ], 12);
  assertTidy(placed);
  assert.deepEqual(places(placed), {
    c: [6, 0, 6, 4],
    a: [0, 0, 6, 4],
    b: [3, 4, 6, 4],
  });
});

test('a block as tall as its content pushes the ones below it', () => {
  const chartTop = rows => find(placeBlocks([
    text('intro', rows, { x: 0, y: 0, w: 12 }),
    chart('a', { x: 0, y: 2, w: 6, h: 5 }),
  ], 12), 'a').y;
  assert.deepEqual([1, 2, 5].map(chartTop), [1, 2, 5]);
});

test('content height in whole rows', () => {
  const rows = [0, 32, 32.3, 33, 76, 77].map(height => rowsForHeight(height, 32, 12));
  assert.deepEqual(rows, [1, 1, 1, 2, 2, 3]);
});

test('narrow forms: 6 columns pair the small blocks, 1 column stacks all', () => {
  assert.deepEqual([1600, 720, 719, 440, 439].map(columnsFor), [12, 12, 6, 6, 1]);
  const items = [
    chart('wide', { x: 0, y: 0, w: 8, h: 7 }),
    chart('small', { x: 8, y: 0, w: 4, h: 7 }),
    chart('left', { x: 0, y: 7, w: 3, h: 5 }),
    chart('rest', { x: 3, y: 7, w: 9, h: 5 }),
  ];
  assert.deepEqual(places(placeBlocks(items, 6)), {
    wide: [0, 0, 6, 7],
    small: [0, 7, 3, 7],
    left: [3, 7, 3, 5],
    rest: [0, 14, 6, 5],
  });
  assert.equal(find(placeBlocks(items.slice(0, 2), 6), 'small').w, 6);
  const one = placeBlocks(items, 1);
  assertTidy(one, 1);
  assert.deepEqual(one.map(block => block.id), ['wide', 'small', 'left', 'rest']);
});

test('a height chosen for 12 columns grows with the text in the narrow forms', () => {
  const items = [text('notes', 6, { x: 0, y: 0, w: 4, h: 3 })];
  assert.equal(placeBlocks(items, 12)[0].h, 3);
  assert.equal(placeBlocks(items, 1)[0].h, 6);
});

const page = placeBlocks([
  chart('top', { x: 0, y: 0, w: 12, h: 3 }),
  chart('left', { x: 0, y: 3, w: 8, h: 7 }),
  chart('right', { x: 8, y: 3, w: 4, h: 7 }),
  chart('bottom', { x: 0, y: 10, w: 6, h: 6 }),
], 12);

test('dragging: neighbours change places at their middle and come back', () => {
  const top = find(page, 'top');
  assert.equal(find(arrangeBlock(page, { ...top, y: 3 }), 'top').y, 0);
  assert.deepEqual(places(arrangeBlock(page, { ...top, y: 4 })), {
    left: [0, 0, 8, 7],
    right: [8, 0, 4, 7],
    top: [0, 7, 12, 3],
    bottom: [0, 10, 6, 6],
  });
  assert.deepEqual(places(arrangeBlock(page, top)), places(page));
});

test('dragging a block over the one beside it swaps them', () => {
  const toRight = places(arrangeBlock(page, { ...find(page, 'left'), x: 4 }));
  assert.deepEqual(toRight.left, [4, 3, 8, 7]);
  assert.deepEqual(toRight.right, [0, 3, 4, 7]);
  assert.deepEqual(places(arrangeBlock(page, { ...find(page, 'right'), x: 0 })), toRight);
});

test('resizing keeps the block in place and pushes the others', () => {
  const wider = arrangeBlock(page, { ...find(page, 'right'), x: 4, w: 8 });
  assertTidy(wider);
  assert.deepEqual(places(wider).right, [4, 3, 8, 7]);
  assert.deepEqual(places(wider).left, [0, 10, 8, 7]);
  const taller = places(arrangeBlock(page, { ...find(page, 'left'), h: 9 }));
  assert.deepEqual(taller.left, [0, 3, 8, 9]);
  assert.equal(taller.bottom[1], 12);
});

test('every place a block can be dragged to is tidy', () => {
  for (const block of page) {
    for (let x = 0; x + block.w <= 12; x += 1) {
      for (let y = 0; y < 20; y += 1) {
        const placed = arrangeBlock(page, { ...block, x, y });
        assert.equal(placed.length, page.length);
        assert.equal(find(placed, block.id).x, x);
        assertTidy(placed);
      }
    }
  }
});

test('keyboard: up and down pass the next block, sizes stop at the smallest', () => {
  const down = moveByKey(page, 'top', 'down');
  assert.equal(find(down, 'top').y, 7);
  assert.equal(find(moveByKey(down, 'top', 'up'), 'top').y, 0);
  assert.deepEqual(places(moveByKey(page, 'top', 'up')), places(page));
  assert.deepEqual(places(moveByKey(page, 'right', 'right')), places(page));
  let small = page;
  for (let step = 0; step < 10; step += 1) {
    small = resizeByKey(small, 'bottom', 'chart', 'left');
    small = resizeByKey(small, 'bottom', 'chart', 'up');
  }
  assert.deepEqual([find(small, 'bottom').w, find(small, 'bottom').h], [3, 4]);
});

test('saving: only what differs from the file, heights only when the user chose them', () => {
  const items = [
    text('intro', 2, { x: 0, y: 0, w: 12 }),
    chart('a', { x: 0, y: 2, w: 6, h: 7 }),
    chart('b', { x: 6, y: 2, w: 6 }),
  ];
  const before = placeBlocks(items, 12);
  assert.deepEqual(changedLayouts(before, before, items), {});
  assert.deepEqual(changedLayouts(before, arrangeBlock(before, { ...find(before, 'a'), x: 6 }), items), {
    a: { x: 6, y: 2, w: 6, h: 7 },
    b: { x: 0, y: 2, w: 6 },
  });
  const taller = resizeByKey(before, 'intro', 'text', 'down');
  assert.deepEqual(changedLayouts(before, taller, items).intro, { x: 0, y: 0, w: 12, h: 3 });
  const fixed = [text('intro', 2, { x: 0, y: 0, w: 12, h: 3 })];
  const fixedPlace = placeBlocks(fixed, 12);
  const fitted = resizeByKey(fixedPlace, 'intro', 'text', 'up');
  assert.deepEqual(changedLayouts(fixedPlace, fitted, fixed), { intro: { x: 0, y: 0, w: 12 } });
});

test('a slow answer does not undo a newer change', () => {
  const first = { x: 0, y: 0, w: 6, h: 7 };
  const second = { x: 3, y: 0, w: 6, h: 7 };
  const third = { x: 6, y: 0, w: 6, h: 7 };
  let sent = mergeLayouts({}, { a: second }, () => first);
  sent = mergeLayouts(sent, { a: third }, () => second);
  assert.equal(settleLayouts(sent, new Map([['a', first]])), sent);
  assert.equal(settleLayouts(sent, new Map([['a', second]])), sent);
  assert.deepEqual(settleLayouts(sent, new Map([['a', third]])), {});
  // Somebody edited the file: it wins.
  assert.deepEqual(settleLayouts(sent, new Map([['a', { x: 1, y: 0, w: 4, h: 7 }]])), {});
});
