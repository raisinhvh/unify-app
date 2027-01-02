import test from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, checkedTime, emptyPicture, newLayer, newTime, readPicture } from '../dist/creatives/picture.mjs';
import {
  closeGap, duplicateClip, frameAt, freeTrack, isFree, loudnessAt, motionAt, overlaps, splitClip, trackEnd, trimmed, videoFrames,
} from '../dist/creatives/timeline.mjs';

const FPS = 30;
const FORMAT = { width: 1920, height: 1080 };
const FULL = { x: 960, y: 540, width: 1920, height: 1080, rotation: 0, flip: false };
const video = { type: 'video', file: 'media/a.mp4', width: 1920, height: 1080, duration: 10, sound: true };
const audio = { type: 'audio', file: 'media/b.m4a', duration: 20 };
const still = { type: 'image', file: 'layers/c.png', width: 400, height: 200 };

const clip = (id, start, length, options = {}) => {
  const { content = video, placement = FULL, track = 0, ...time } = options;
  return { ...newLayer(id, id, content, { ...placement }), time: { ...newTime(start, length, track), ...time } };
};
const pictureOf = (...layers) => ({ ...emptyPicture(), layers });
const user = { by: 'user', at: 10 };
const agent = { by: 'agent', at: 20 };
const ids = moment => moment.picture.layers.map(layer => layer.id);
const at = (picture, frame) => frameAt(picture, frame, FPS, FORMAT);

test('two clips that touch never share or miss a frame', () => {
  const picture = pictureOf(clip('one', 0, 1.0167), clip('two', 1.0167, 1));
  for (let frame = 0; frame < videoFrames(picture, FPS); frame++) assert.equal(at(picture, frame).picture.layers.length, 1, `frame ${frame}`);
  assert.deepEqual(at(picture, videoFrames(picture, FPS)).picture.layers, []);
});

test('a frame names the moment of the recording, with speed, and holds its last picture', () => {
  const picture = pictureOf(clip('one', 1, 8, { from: 2, speed: 2 }));
  const [source] = at(picture, 60).sources;
  assert.equal(source.time, 4);
  assert.equal(source.layer, 'one');
  const [layer] = at(picture, 60).picture.layers;
  assert.deepEqual(layer.content, { type: 'image', file: source.key, width: 1920, height: 1080 });
  assert.equal(layer.time, undefined);
  assert.ok(at(picture, 260).sources[0].time < 10);
  assert.equal(picture.layers[0].content.type, 'video');
});

test('sounds and hidden clips are not drawn, and higher tracks are in front', () => {
  const picture = pictureOf(
    clip('title', 0, 2, { content: still, track: 1 }),
    clip('shot', 0, 2),
    clip('music', 0, 9, { content: audio }),
    { ...clip('gone', 0, 20), hidden: true },
  );
  assert.deepEqual(ids(at(picture, 0)), ['shot', 'title']);
  assert.equal(videoFrames(picture, FPS), 270);
});

test('a transition keeps the clip before it underneath until the next one is in', () => {
  const next = clip('two', 1, 2, { enter: { type: 'fade', length: 0.5 } });
  const picture = pictureOf(clip('one', 0, 1), next);
  const during = at(picture, 37);
  assert.deepEqual(ids(during), ['one', 'two']);
  assert.equal(during.picture.layers[0].opacity, 1);
  assert.ok(Math.abs(during.picture.layers[1].opacity - 7 / 15) < 1e-9);
  assert.deepEqual(ids(at(picture, 45)), ['two']);
  // A small one does not hide what is under it, which therefore fades away.
  const small = pictureOf(clip('one', 0, 1), { ...next, placement: { ...FULL, width: 400, height: 200 } });
  assert.ok(at(small, 37).picture.layers[0].opacity < 1);
  // Nothing stays under a clip that does not touch it.
  assert.deepEqual(ids(at(pictureOf(clip('one', 0, 0.5), next), 31)), ['two']);
});

test('slides start outside the frame and leave on the other side', () => {
  const picture = pictureOf(clip('one', 0, 2, {
    content: still,
    placement: { ...FULL, width: 400, height: 200 },
    enter: { type: 'slideLeft', length: 0.5 },
    leave: { type: 'slideLeft', length: 0.5 },
  }));
  const middle = frame => at(picture, frame).picture.layers[0].placement.x;
  assert.equal(middle(0), 1920 + 200);
  assert.ok(middle(5) < middle(1));
  assert.equal(middle(30), 960);
  assert.ok(middle(59) < 960 && middle(59) > -200);
});

test('movement goes between its keys and stays put outside them', () => {
  const key = (time, x, ease = 'linear') => ({ at: time, x, y: 0, scale: 1, rotation: 0, opacity: 1, ease });
  const keys = [key(1, 0), key(2, 100, 'hold'), key(3, 300)];
  assert.deepEqual([0, 1.5, 2.9, 3, 9].map(time => motionAt(keys, time).x), [0, 50, 100, 300, 300]);
  const picture = pictureOf(clip('one', 0, 4, { keys: [{ ...key(0, 10), scale: 2 }] }));
  const [layer] = at(picture, 10).picture.layers;
  assert.equal(layer.placement.x, 970);
  assert.equal(layer.placement.width, 3840);
});

test('fades shape the sound', () => {
  const time = { ...newTime(0, 4), volume: 0.5, fadeIn: 1, fadeOut: 2 };
  assert.deepEqual([-1, 0, 0.5, 1, 3, 4].map(moment => loudnessAt(time, moment)), [0, 0, 0.25, 0.5, 0.25, 0]);
});

test('trimming keeps the picture under the other end and stops where the recording does', () => {
  const one = clip('one', 2, 3, { from: 1, speed: 2, keys: [{ at: 1, x: 5, y: 0, scale: 1, rotation: 0, opacity: 1, ease: 'smooth' }] });
  const start = trimmed(one, 'start', 75, FPS);
  assert.deepEqual([start.start, start.length, start.from, start.keys[0].at], [2.5, 2.5, 2, 0.5]);
  // Only half a second of the clip's time is recorded before it.
  assert.equal(trimmed(one, 'start', 0, FPS).start, 1.5);
  assert.equal(trimmed(one, 'start', 0, FPS).from, 0);
  // 9 seconds at twice the speed are left.
  assert.equal(trimmed(one, 'end', 9999, FPS).length, 4.5);
  assert.equal(trimmed(one, 'end', 0, FPS).length, 1 / FPS);
  assert.equal(trimmed(clip('words', 1, 1, { content: still }), 'end', 900, FPS).length, 29);
});

test('splitting shows exactly the same video as before', () => {
  const one = clip('one', 0, 4, {
    from: 1,
    speed: 1.5,
    fadeIn: 0.5,
    fadeOut: 0.5,
    enter: { type: 'fade', length: 0.5 },
    leave: { type: 'zoom', length: 0.5 },
    keys: [0, 4].map(time => ({ at: time, x: time * 50, y: 0, scale: 1, rotation: 0, opacity: 1, ease: 'linear' })),
  });
  const before = pictureOf(one);
  const after = applyChanges(before, splitClip(one, 50, FPS, 'two'), user);
  assert.equal(after.layers.length, 2);
  for (let frame = 0; frame < 120; frame++) {
    const [was] = at(before, frame).picture.layers;
    const now = at(after, frame).picture.layers;
    assert.equal(now.length, 1);
    assert.equal(now[0].content.file, was.content.file, `frame ${frame}`);
    assert.ok(Math.abs(now[0].placement.x - was.placement.x) < 1e-6);
    assert.ok(Math.abs(now[0].opacity - was.opacity) < 1e-9);
  }
  assert.equal(after.layers[0].time.fadeOut, 0);
  assert.equal(after.layers[1].time.fadeIn, 0);
  assert.deepEqual(splitClip(one, 0, FPS, 'x'), []);
  assert.deepEqual(splitClip(one, 120, FPS, 'x'), []);
});

test('free places, overlaps and track ends count sounds and pictures apart', () => {
  const picture = pictureOf(clip('one', 0, 2), clip('two', 1, 2), clip('music', 0, 5, { content: audio }));
  assert.deepEqual(overlaps(picture, FPS).map(pair => pair.map(item => item.id)), [['one', 'two']]);
  assert.equal(isFree(picture, false, 0, 3, 1, FPS), true);
  assert.equal(isFree(picture, false, 0, 2.9, 1, FPS), false);
  assert.equal(isFree(picture, false, 0, 0, 1, FPS, ['one']), true);
  assert.equal(freeTrack(picture, false, 0, 1, FPS), 1);
  assert.equal(freeTrack(picture, true, 0, 1, FPS), 1);
  assert.equal(trackEnd(picture, false, 0), 3);
  assert.equal(trackEnd(picture, true, 0), 5);
});

test('a copy goes after its clip, or above it when there is no room', () => {
  const one = clip('one', 0, 1);
  const beside = applyChanges(pictureOf(one), duplicateClip(pictureOf(one), one, FPS, 'copy'), user);
  assert.deepEqual([beside.layers[1].time.start, beside.layers[1].time.track], [1, 0]);
  assert.deepEqual(beside.layers[1].placement, one.placement);
  const full = pictureOf(one, clip('two', 1, 1));
  const above = applyChanges(full, duplicateClip(full, one, FPS, 'copy'), user).layers.find(layer => layer.id === 'copy');
  assert.deepEqual([above.time.start, above.time.track], [0, 1]);
});

test('closing a gap moves everything after it, unless that would push clips into each other', () => {
  const starts = picture => Object.fromEntries(picture.layers.map(layer => [layer.id, layer.time.start]));
  const picture = pictureOf(clip('one', 0, 1), clip('two', 3, 1), clip('title', 3, 1, { content: still, track: 1 }));
  assert.deepEqual(starts(applyChanges(picture, closeGap(picture, false, 0, 45, FPS), user)), { one: 0, two: 1, title: 1 });
  const held = pictureOf(...picture.layers, clip('music', 0, 2.5, { content: audio }), clip('bang', 3, 1, { content: audio }));
  assert.deepEqual(starts(applyChanges(held, closeGap(held, false, 0, 45, FPS), user)), { one: 0, two: 1, title: 3, music: 0, bang: 3 });
  assert.deepEqual(closeGap(picture, false, 0, 10, FPS), []);
  assert.deepEqual(closeGap(picture, false, 0, 500, FPS), []);
});

test('the time, sound and movement of a clip are protected apart', () => {
  const set = (picture, time, context) => applyChanges(picture, [{ do: 'set', layer: 'one', values: { time } }], context);
  const edited = set(pictureOf(clip('one', 0, 1)), { start: 2 }, user);
  assert.deepEqual(edited.layers[0].yours, { time: 10 });
  assert.throws(() => set(edited, { length: 3 }, agent), /The user set when "one" shows by hand/);
  assert.equal(set(edited, { volume: 0.5, start: undefined }, agent).layers[0].time.volume, 0.5);
  assert.equal(set(edited, { enter: { type: 'fade' } }, agent).layers[0].time.enter.length, 0.4);
  assert.equal(set(edited, { start: 4 }, { ...agent, noteAt: 15, replaceYours: true }).layers[0].time.start, 4);
});

test('clips take new recordings, but a sound never becomes a picture', () => {
  const content = { ...video, file: 'media/new.mp4', width: 1000, height: 1000 };
  const picture = pictureOf(clip('one', 0, 1), clip('music', 0, 1, { content: audio }));
  const replaced = applyChanges(picture, [{ do: 'content', layer: 'one', content }], agent).layers[0];
  assert.deepEqual([replaced.placement.width, replaced.placement.height], [1920, 1920]);
  assert.throws(() => applyChanges(picture, [{ do: 'content', layer: 'music', content }], agent), /sound and a picture/);
  assert.throws(() => applyChanges(picture, [{ do: 'content', layer: 'one', content: { ...content, file: '../x.mp4' } }], agent), /missing/);
});

test('times are kept in range and survive saving', () => {
  const time = checkedTime({ start: -4, length: 2, track: 2.6, speed: 99, fadeIn: 9, keys: [{ at: 1 }, { at: 0, x: 3 }] });
  assert.deepEqual([time.start, time.track, time.speed, time.fadeIn, time.keys[0].x], [0, 3, 10, 2, 3]);
  assert.throws(() => checkedTime({ start: 0, length: 1, enter: { type: 'swirl' } }), /no transition "swirl"/);
  assert.throws(() => checkedTime({ start: 0, length: NaN }), /length must be a number/);
  const picture = pictureOf(clip('one', 0, 1, { enter: { type: 'pop', length: 0.3 } }), clip('music', 0, 1, { content: audio }));
  assert.deepEqual(readPicture(JSON.parse(JSON.stringify(picture))), picture);
  assert.throws(
    () => applyChanges(pictureOf(newLayer('flat', 'flat', still, FULL)), [{ do: 'set', layer: 'flat', values: { time: { start: 1 } } }], user),
    /Only the clips of a video/,
  );
});
