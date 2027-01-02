import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { compose, composeAsync, newComposeCache } from '../dist/creativesCompose.mjs';
import { EFFECTS, emptyPicture, newLayer } from '../dist/creatives/picture.mjs';

/* Building blocks -------------------------------------------------------------------------------------------- */

const pixels = (width, height, paint) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(paint(x, y), (y * width + x) * 4);
  }
  return { width, height, data };
};

const solid = (width, height, color) => pixels(width, height, () => color);

const at = (image, x, y) => [...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)];

const near = (actual, expected, slack = 2, what = '') => {
  expected.forEach((value, i) => assert.ok(Math.abs(actual[i] - value) <= slack, `${what} got ${actual} wanted ${expected}`));
};

const box = (x, y, width, height, more = {}) => ({ x, y, width, height, rotation: 0, flip: false, ...more });

const image = (id, file, placement, size, more = {}) =>
  ({ ...newLayer(id, id, { type: 'image', file, width: size, height: size }, placement), ...more });

const fill = (id, color, placement, more = {}) => ({ ...newLayer(id, id, { type: 'fill', color, angle: 0 }, placement), ...more });

const effect = (type, values = {}, color = EFFECTS[type].color) => ({
  id: type,
  type,
  on: true,
  values: { ...Object.fromEntries(Object.entries(EFFECTS[type].fields).map(([key, field]) => [key, field.neutral])), ...values },
  ...(color ? { color } : {}),
});

const picture = (layers, effects = []) => ({ ...emptyPicture(), layers, effects });

const render = (what, sources = {}, size = 40, more = {}) => compose({
  picture: what,
  format: { width: size, height: size },
  width: size,
  height: size,
  source: file => sources[file],
  ...more,
});

/** Four coloured quarters: red, green, blue, white. */
const quarters = pixels(20, 20, (x, y) => y < 10 ? (x < 10 ? [255, 0, 0, 255] : [0, 255, 0, 255]) : (x < 10 ? [0, 0, 255, 255] : [255, 255, 255, 255]));

const RED = [255, 0, 0, 255];
const GREEN = [0, 255, 0, 255];
const BLUE = [0, 0, 255, 255];
const WHITE = [255, 255, 255, 255];
const CLEAR = [0, 0, 0, 0];

/* Layers ----------------------------------------------------------------------------------------------------- */

test('a layer lands in its box and the rest stays see-through', () => {
  const out = render(picture([image('a', 'q', box(20, 20, 20, 20), 20)]), { q: quarters });
  near(at(out, 10, 10), RED, 0);
  near(at(out, 29, 10), GREEN, 0);
  near(at(out, 10, 29), BLUE, 0);
  near(at(out, 29, 29), WHITE, 0);
  near(at(out, 9, 10), CLEAR, 0);
  near(at(out, 30, 29), CLEAR, 0);
});

test('a box between pixels has a soft edge', () => {
  const out = render(picture([fill('a', '#ff0000', box(20.5, 20, 10, 10))]));
  near(at(out, 15, 20), [255, 0, 0, 128]);
  near(at(out, 20, 20), RED, 0);
});

test('hidden, invisible and sourceless layers are skipped', () => {
  const out = render(picture([
    fill('a', '#ff0000', box(20, 20, 40, 40), { hidden: true }),
    fill('b', '#ff0000', box(20, 20, 40, 40), { opacity: 0 }),
    image('c', 'gone', box(20, 20, 40, 40), 20),
  ]));
  assert.ok(out.data.every(value => value === 0));
});

test('crop shows only what is left, in the whole box', () => {
  const layer = image('a', 'q', box(20, 20, 20, 20), 20, { crop: { left: 0.5, top: 0, right: 0, bottom: 0.5 } });
  const out = render(picture([layer]), { q: quarters });
  for (const [x, y] of [[10, 10], [29, 29], [20, 20]]) near(at(out, x, y), GREEN, 0);
});

test('flip mirrors and rotation turns clockwise', () => {
  const flipped = render(picture([image('a', 'q', box(20, 20, 20, 20, { flip: true }), 20)]), { q: quarters });
  near(at(flipped, 10, 10), GREEN, 0);
  near(at(flipped, 29, 10), RED, 0);
  const turned = render(picture([image('a', 'q', box(20, 20, 20, 20, { rotation: 90 }), 20)]), { q: quarters });
  near(at(turned, 29, 10), RED, 0);
  near(at(turned, 29, 29), GREEN, 0);
  near(at(turned, 10, 10), BLUE, 0);
});

test('a fill blends from top to bottom at 0 and right to left at 90', () => {
  const blend = angle => render(picture([{ ...newLayer('a', 'a', { type: 'fill', color: '#000000', to: '#ffffff', angle }, box(20, 20, 40, 40)) }]));
  assert.ok(at(blend(0), 20, 1)[0] < 20 && at(blend(0), 20, 38)[0] > 235);
  assert.ok(at(blend(90), 38, 20)[0] < 20 && at(blend(90), 1, 20)[0] > 235);
});

test('half see-through layers mix by alpha', () => {
  const out = render(picture([fill('a', '#0000ff', box(20, 20, 40, 40)), fill('b', '#ff0000', box(20, 20, 40, 40), { opacity: 0.5 })]));
  near(at(out, 5, 5), [128, 0, 128, 255]);
  const alone = render(picture([fill('b', '#ff0000', box(20, 20, 40, 40), { opacity: 0.5 })]));
  near(at(alone, 5, 5), [255, 0, 0, 128]);
});

test('shrinking averages instead of skipping pixels, without dark fringes', () => {
  const checks = pixels(256, 256, (x, y) => (x + y) % 2 ? WHITE : [0, 0, 0, 255]);
  const out = render(picture([image('a', 'c', box(20, 20, 16, 16), 256)]), { c: checks });
  near(at(out, 20, 20), [128, 128, 128, 255], 3);
  const holes = pixels(64, 64, x => x % 2 ? WHITE : [0, 0, 0, 0]);
  const thin = render(picture([image('a', 'h', box(20, 20, 16, 16), 64)]), { h: holes });
  near(at(thin, 20, 20), [255, 255, 255, 128], 3);
});

test('every blend mode on known colours', () => {
  // 64 below, 192 above.
  const expected = { normal: 192, multiply: 48, screen: 208, overlay: 96, softLight: 96, add: 255 };
  for (const [blend, value] of Object.entries(expected)) {
    const out = render(picture([fill('a', '#404040', box(20, 20, 40, 40)), fill('b', '#c0c0c0', box(20, 20, 40, 40), { blend })]));
    near(at(out, 20, 20), [value, value, value, 255], 2, blend);
    const alone = render(picture([fill('b', '#c0c0c0', box(20, 20, 40, 40), { blend })]));
    near(at(alone, 20, 20), [192, 192, 192, 255], 1, `${blend} on nothing`);
  }
});

/* Effects ---------------------------------------------------------------------------------------------------- */

const noisy = pixels(32, 32, (x, y) => [(x * 37 + y * 11) % 256, (x * 5 + y * 71) % 256, (x * y) % 256, (x * 9 + y * 13) % 256]);

test('neutral effects give back the exact same pixels', () => {
  const plain = [image('a', 'n', box(20, 20, 32, 32), 32)];
  const expected = render(picture(plain), { n: noisy });
  const layered = [{ ...plain[0], effects: ['color', 'blur', 'outline', 'glow', 'shadow'].map(type => effect(type)) }];
  const whole = ['color', 'blur', 'vignette', 'bloom', 'grain'].map(type => effect(type));
  const out = render(picture(layered, whole), { n: noisy });
  assert.deepEqual(out.data, expected.data);
});

test('saturation 0 is grey', () => {
  const layer = image('a', 'q', box(20, 20, 20, 20), 20, { effects: [effect('color', { saturation: 0 })] });
  const out = render(picture([layer]), { q: quarters });
  for (const [x, y] of [[10, 10], [29, 10], [10, 29]]) {
    const [red, green, blue] = at(out, x, y);
    assert.ok(red === green && green === blue);
  }
  near(at(out, 10, 10), [54, 54, 54, 255]);
});

test('brightness, contrast, warmth and hue move colours the right way', () => {
  const grey = effects => at(render(picture([fill('a', '#808080', box(20, 20, 40, 40), { effects })])), 20, 20);
  assert.ok(grey([effect('color', { exposure: 1 })])[0] > 170);
  near(grey([effect('color', { contrast: 2 })]), [128, 128, 128, 255]);
  const warm = grey([effect('color', { temperature: 1 })]);
  assert.ok(warm[0] > warm[2] + 30);
  const turned = at(render(picture([fill('a', '#ff0000', box(20, 20, 40, 40), { effects: [effect('color', { hue: 120 })] })])), 20, 20);
  assert.ok(turned[1] > turned[0]);
});

test('outline, glow and shadow reach outside the box', () => {
  const dressed = effects => render(picture([fill('a', '#ff0000', box(20, 20, 10, 10), { effects })]));
  const outline = dressed([effect('outline', { size: 4, opacity: 1 }, '#00ff00')]);
  near(at(outline, 12, 20), GREEN, 1);
  near(at(outline, 20, 20), RED, 0);
  near(at(outline, 9, 20), CLEAR, 1);
  assert.ok(at(outline, 11, 11)[3] < 128, 'the corner is round');
  const glow = dressed([effect('glow', { size: 8, opacity: 1 }, '#0000ff')]);
  assert.ok(at(glow, 13, 20)[3] > 20 && at(glow, 13, 20)[2] === 255);
  const shadow = dressed([effect('shadow', { x: 0, y: 8, blur: 0, opacity: 0.5 }, '#000000')]);
  near(at(shadow, 20, 30), [0, 0, 0, 128]);
  near(at(shadow, 20, 23), RED, 0);
  near(at(shadow, 20, 13), CLEAR, 0);
});

test('a shadow of a layer just off the picture still falls into it', () => {
  const layer = fill('a', '#ff0000', box(-10, 20, 10, 10), { effects: [effect('shadow', { x: 20, y: 0, opacity: 1 })] });
  near(at(render(picture([layer])), 10, 20), [0, 0, 0, 255], 0);
});

test('layer blur spreads, picture blur keeps the border solid', () => {
  const soft = render(picture([fill('a', '#ff0000', box(20, 20, 10, 10), { effects: [effect('blur', { radius: 6 })] })]));
  assert.ok(at(soft, 13, 20)[3] > 0 && at(soft, 16, 20)[3] < 255);
  near(at(soft, 13, 20), [255, 0, 0], 1);
  const whole = render(picture([fill('a', '#ff0000', box(20, 20, 40, 40))], [effect('blur', { radius: 6 })]));
  near(at(whole, 0, 0), RED, 0);
});

test('vignette darkens the corners, bloom brightens around light, grain is steady', () => {
  const grey = [fill('a', '#808080', box(20, 20, 40, 40))];
  const dark = render(picture(grey, [effect('vignette', { amount: 1 })]));
  assert.ok(at(dark, 0, 0)[0] < 15);
  near(at(dark, 20, 20), [128, 128, 128, 255], 0);
  const lit = [fill('a', '#404040', box(20, 20, 40, 40)), fill('b', '#ffffff', box(20, 20, 8, 8))];
  const bloom = render(picture(lit, [effect('bloom', { amount: 1, size: 10 })]));
  assert.ok(at(bloom, 14, 20)[0] > 70);
  const first = render(picture(grey, [effect('grain', { amount: 0.5 })]));
  const second = render(picture(grey, [effect('grain', { amount: 0.5 })]));
  assert.deepEqual(first.data, second.data);
  assert.ok(new Set(first.data.filter((_, i) => i % 4 === 0)).size > 10);
});

/* Cache, sizes and cancelling -------------------------------------------------------------------------------- */

const scene = () => picture([
  fill('back', '#203040', box(40, 40, 80, 80)),
  image('one', 'q', box(30, 30, 24, 24), 20, { effects: [effect('shadow', { y: 4, blur: 6, opacity: 0.6 })] }),
  image('two', 'n', box(50, 44, 32, 32), 32, { blend: 'screen', effects: [effect('glow', { size: 6, opacity: 0.8 }, '#ff8800')] }),
  fill('top', '#ff0000', box(40, 60, 20, 10), { opacity: 0.7, effects: [effect('outline', { size: 3, opacity: 1 })] }),
], [effect('vignette', { amount: 0.4 })]);

test('cached and uncached results stay equal through a sequence of edits', () => {
  const sources = { q: quarters, n: noisy };
  const cache = newComposeCache();
  const now = scene();
  const edits = [
    () => {},
    () => {},
    () => { now.layers[3].placement.x += 7; },
    () => { now.layers[3].placement.x += 70; },
    () => { now.layers[3].placement.x -= 70; },
    () => { now.layers[3].content.color = '#00ff00'; },
    () => { now.layers[3].opacity = 0.4; },
    () => {},
    () => { now.layers[1].effects[0].values.blur = 2; },
    () => { now.layers[1].placement.width = 30; },
    () => { now.layers[2].hidden = true; },
    () => { now.layers[2].hidden = false; },
    () => { now.layers.reverse(); },
    () => { now.effects.push(effect('blur', { radius: 3 })); },
    () => { now.effects = []; },
    () => { now.layers.pop(); },
  ];
  edits.forEach((edit, step) => {
    edit();
    const cached = render(now, sources, 80, { cache });
    const fresh = render(now, sources, 80);
    assert.deepEqual(cached.data, fresh.data, `step ${step}`);
    // What the caller does to the result must not reach the cache.
    cached.data.fill(7);
  });
});

test('the cache drops what the picture no longer has', () => {
  const cache = newComposeCache();
  render(scene(), { q: quarters, n: noisy }, 80, { cache });
  render(picture([]), {}, 80, { cache });
  assert.ok(cache.entries.size <= 3, [...cache.entries.keys()].join('\n'));
});

/** Box average over `factor` x `factor`, weighted by alpha. */
const shrink = (source, factor) => pixels(source.width / factor, source.height / factor, (x, y) => {
  const sum = [0, 0, 0, 0];
  for (let dy = 0; dy < factor; dy++) {
    for (let dx = 0; dx < factor; dx++) {
      const [red, green, blue, alpha] = at(source, x * factor + dx, y * factor + dy);
      sum[0] += red * alpha;
      sum[1] += green * alpha;
      sum[2] += blue * alpha;
      sum[3] += alpha;
    }
  }
  return [sum[0] / (sum[3] || 1), sum[1] / (sum[3] || 1), sum[2] / (sum[3] || 1), sum[3] / factor / factor];
});

test('a small preview looks like the export made small', () => {
  const smooth = pixels(256, 256, (x, y) => [x, y, 128, 255]);
  const what = picture([
    fill('back', '#304050', box(200, 200, 400, 400)),
    image('a', 's', box(180, 170, 220, 220, { rotation: 20 }), 256, {
      effects: [effect('outline', { size: 12, opacity: 1 }), effect('shadow', { x: 16, y: 24, blur: 32, opacity: 0.7 })],
    }),
  ], [effect('vignette', { amount: 0.5 }), effect('blur', { radius: 8 })]);
  const input = { picture: what, format: { width: 400, height: 400 }, source: () => smooth };
  const full = compose({ ...input, width: 400, height: 400 });
  const small = compose({ ...input, width: 100, height: 100, cache: newComposeCache() });
  const wanted = shrink(full, 4);
  let total = 0;
  for (let i = 0; i < small.data.length; i++) total += Math.abs(small.data[i] - wanted.data[i]);
  assert.ok(total / small.data.length < 3, `mean difference ${total / small.data.length}`);
});

test('composeAsync pauses, finishes, and stops when cancelled without spoiling the cache', async () => {
  const size = 900;
  const what = picture([
    fill('back', '#203040', box(450, 450, 900, 900)),
    fill('a', '#ff0000', box(450, 450, 600, 600), { effects: [effect('shadow', { y: 20, blur: 40, opacity: 0.5 })] }),
  ]);
  const cache = newComposeCache();
  const input = { picture: what, format: { width: size, height: size }, width: size, height: size, source: () => undefined, cache };
  let pauses = 0;
  const pause = async () => { pauses++; };
  assert.equal(await composeAsync(input, pause, () => pauses >= 3), undefined);
  assert.equal(pauses, 3);
  const out = await composeAsync(input, pause);
  assert.ok(pauses > 10);
  assert.deepEqual(out.data, compose({ ...input, cache: undefined }).data);
});

test('whole-pixel opaque copy matches the resampling and blending path', () => {
  const source = pixels(64, 48, (x, y) => [x * 3, y * 5, (x + y) * 2, 255]);
  for (const [x, y] of [[32, 24], [26, 20], [35, 28]]) {
    const fast = image('fast', 's', box(x, y, 64, 48), 64);
    const slow = { ...fast, blend: 'multiply' };
    const input = { format: { width: 64, height: 48 }, width: 64, height: 48, source: () => source };
    const copied = compose({ ...input, picture: picture([fast]) });
    const blended = compose({ ...input, picture: picture([slow]) });
    for (let index = 0; index < copied.data.length; index++) {
      assert.ok(Math.abs(copied.data[index] - blended.data[index]) <= 1, `pixel ${index}: ${copied.data[index]} vs ${blended.data[index]}`);
    }
  }
});

test('grain changes between video frames but stays fixed for a picture', () => {
  const what = picture([fill('base', '#808080', box(20, 20, 40, 40))], [effect('grain', { amount: 0.7 })]);
  const fixed = render(what);
  assert.deepEqual(fixed.data, render(what).data);
  const moving = render(what, {}, 40, { grainSeed: 1 });
  assert.notDeepEqual(fixed.data, moving.data);
});
