import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { build } from 'esbuild';
import { Segmenter } from '../dist/voice/segmenter.mjs';
import { Dictation, defaultVoiceCommands, liveText, splitVoiceCommands } from '../dist/voice/dictation.mjs';
import { hasRoomForParakeet, parseNvidiaMemory } from '../dist/voice/videoMemory.mjs';
import { tidyWhisper } from '../dist/voice/whisperText.mjs';

const draftBundle = await build({
  entryPoints: ['src/renderer/voice/draftText.ts'],
  bundle: true,
  format: 'esm',
  write: false,
});
const { editBetween, joinParts, moveRange, spaced } = await import(
  `data:text/javascript;base64,${Buffer.from(draftBundle.outputFiles[0].text).toString('base64')}`
);

const commands = defaultVoiceCommands();
const tick = (milliseconds = 0) => new Promise(resolve => setTimeout(resolve, milliseconds));
const quiet = seconds => new Int16Array(Math.round(seconds * 16_000));
const loud = seconds => quiet(seconds).fill(4000);

function recordSegments() {
  const events = [];
  const segmenter = new Segmenter({
    onStart: () => events.push('start'),
    onEnd: samples => events.push(samples.length / 16_000),
  });
  return { segmenter, events };
}

/** A dictation whose transcriber answers only when told to. */
function recordDictation(detector) {
  const events = [];
  const requests = [];
  const dictation = new Dictation(commands, (samples, live) => new Promise((resolve, reject) => {
    requests.push({ live, seconds: samples.length / 16_000, resolve, reject });
  }), {
    onText: (target, utterance, text) => events.push(['text', target, utterance, text]),
    onResult: (target, utterance, parts) => events.push(['result', target, utterance, parts]),
    onStopped: error => events.push(['stopped', error]),
  }, detector);
  return { dictation, events, requests };
}

test('voice: a pause ends a phrase, in chunks of any size', () => {
  const { segmenter, events } = recordSegments();
  const audio = [quiet(1), loud(1), quiet(0.5), loud(1), quiet(1.2), loud(0.5), quiet(1.2)];
  for (const part of audio) {
    for (let offset = 0; offset < part.length; offset += 1777) segmenter.push(part.subarray(offset, offset + 1777));
  }
  assert.equal(events.filter(event => event === 'start').length, 2, 'half a second of thinking does not split a phrase');
  assert.ok(events[1] >= 3.5 && events[1] < 4.2, `first phrase keeps its preroll and pause (${events[1]} s)`);
  assert.equal(segmenter.active, false);
});

test('voice: a click is not a phrase, and flushing ends one at once', () => {
  const { segmenter, events } = recordSegments();
  segmenter.push(quiet(0.5));
  segmenter.push(loud(0.1));
  segmenter.push(quiet(1.5));
  assert.deepEqual(events, []);
  segmenter.push(loud(0.4));
  segmenter.flush();
  assert.equal(events[0], 'start');
  assert.equal(events.length, 2);
  segmenter.flush();
  assert.equal(events.length, 2);
});

test('voice: words show up while the phrase is still being spoken', async () => {
  const { dictation, events, requests } = recordDictation();
  dictation.push(loud(0.6));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].live, true);
  requests[0].resolve(' Fix the.');
  await tick();
  assert.deepEqual(events, [['text', 0, 1, 'Fix the']]);
  dictation.push(loud(0.3));
  assert.equal(requests.length, 1, 'live passes are spaced out');
  await tick(270);
  dictation.push(loud(0.1));
  assert.equal(requests.length, 2);
  dictation.push(quiet(1.1));
  requests[1].resolve(' Fix the login.');
  await tick();
  assert.equal(requests[2].live, false);
  requests[2].resolve(' Fix the login page.');
  await tick();
  assert.deepEqual(events.at(-1), ['result', 0, 1, [{ text: 'Fix the login page.' }]]);
});

test('voice: each phrase lands in the box it was spoken into', async () => {
  const { dictation, events, requests } = recordDictation();
  dictation.push(loud(0.3));
  dictation.cut(1);
  dictation.push(loud(0.3));
  dictation.stop();
  requests[0].resolve('one');
  await tick();
  requests[1].resolve('two');
  await tick();
  assert.deepEqual(events, [
    ['result', 0, 1, [{ text: 'one' }]],
    ['result', 1, 2, [{ text: 'two' }]],
    ['stopped', undefined],
  ]);
  dictation.push(loud(1));
  assert.equal(requests.length, 2, 'nothing is heard after stopping');
});

test('voice: a failed phrase is reported at the end and loses nothing else', async () => {
  const { dictation, events, requests } = recordDictation();
  dictation.push(loud(0.3));
  dictation.cut(0);
  dictation.push(loud(0.3));
  dictation.stop();
  requests[0].reject(new Error('broken'));
  await tick();
  requests[1].resolve('still here');
  await tick();
  assert.deepEqual(events[0], ['result', 0, 2, [{ text: 'still here' }]]);
  assert.match(events[1][1], /broken/);
});

test('voice: commands are cut out of the text', () => {
  assert.deepEqual(splitVoiceCommands('Fix it. New line. Thanks, scratch that.', commands), [
    { text: 'Fix it.' },
    { action: 'newLine' },
    { text: 'Thanks,' },
    { action: 'deletePhrase' },
  ]);
  assert.equal(liveText(' Fix it new line thanks [BLANK_AUDIO].', commands), 'Fix it\nthanks');
  assert.equal(liveText(' Scratch that.', commands), '');
  assert.deepEqual(joinParts([{ text: 'a' }, { action: 'newLine' }, { text: 'b' }, { action: 'send' }]), [
    { text: 'a\nb' },
    { action: 'send' },
  ]);
});

test('voice: typing around the spoken phrase moves it, typing inside it does not', () => {
  assert.equal(editBetween('same', 'same'), undefined);
  assert.deepEqual(editBetween('hello world', 'hello big world'), { start: 6, end: 6, inserted: 4 });
  const phrase = { start: 6, end: 11 };
  assert.deepEqual(moveRange(phrase, { start: 0, end: 0, inserted: 3 }), { start: 9, end: 14 });
  assert.deepEqual(moveRange(phrase, { start: 11, end: 11, inserted: 3 }), phrase);
  assert.equal(moveRange(phrase, { start: 8, end: 8, inserted: 1 }), undefined);
  assert.equal(moveRange(phrase, { start: 0, end: 11, inserted: 0 }), undefined);
});

test('voice: spaces go only where they belong', () => {
  assert.equal(spaced('there', 'hi', ''), ' there');
  assert.equal(spaced('there', 'hi ', 'you'), 'there ');
  assert.equal(spaced('there', '(', ')'), 'there');
  assert.equal(spaced(', ok', 'hi', ''), ', ok');
});

/** Answers every frame with the same probability, a moment later. */
const detectorSaying = probability => () => async samples => {
  await tick(5);
  return Array(samples.length / 512).fill(probability);
};

test('voice: noise the detector rejects is never transcribed, however loud', async () => {
  const { dictation, events, requests } = recordDictation(detectorSaying(0.05));
  for (let chunk = 0; chunk < 10; chunk++) dictation.push(loud(0.3));
  dictation.stop();
  await tick(150);
  assert.equal(requests.length, 0);
  assert.deepEqual(events, [['stopped', undefined]]);
});

test('voice: soft speech the detector hears is transcribed, and cuts and stops wait for it', async () => {
  const { dictation, events, requests } = recordDictation(detectorSaying(0.9));
  dictation.push(quiet(0.3));
  dictation.cut(1);
  dictation.push(quiet(0.3));
  dictation.stop();
  await tick(60);
  requests[0].resolve('one');
  await tick();
  requests[1].resolve('two');
  await tick();
  assert.deepEqual(events, [
    ['result', 0, 1, [{ text: 'one' }]],
    ['result', 1, 2, [{ text: 'two' }]],
    ['stopped', undefined],
  ]);
});

test('voice: most of the pause after a detected phrase is trimmed', () => {
  const { segmenter, events } = recordSegments();
  const frames = (count, probability) => {
    for (let index = 0; index < count; index++) segmenter.pushDetected(new Int16Array(512), probability);
  };
  frames(10, 0.9);
  frames(40, 0.01);
  assert.equal(events.length, 2);
  assert.ok(Math.abs(events[1] - (10 * 512 / 16_000 + 0.2)) < 0.001, `${events[1]} s`);
});

test('voice: when the detector fails, loudness takes over without losing audio', async () => {
  const { dictation, requests } = recordDictation(() => async () => { throw new Error('gone'); });
  dictation.push(loud(0.6));
  await tick(10);
  assert.equal(requests.length, 1);
  assert.ok(requests[0].seconds >= 0.5);
});

test('voice: Whisper loops collapse, and noise words go only when nothing checked the clip', () => {
  assert.equal(tidyWhisper('okay okay okay okay okay okay', true), 'okay');
  assert.equal(tidyWhisper('Fix this. I know. I know. I know. I know. I know.', true), 'Fix this. I know.');
  assert.equal(tidyWhisper('no no no, stop', true), 'no no no, stop');
  assert.equal(tidyWhisper(' The.', false), '');
  assert.equal(tidyWhisper(' You.', true), ' You.');
  assert.equal(tidyWhisper(' The login page.', false), ' The login page.');
});

test('voice: Parakeet needs room to start, and less to stay', () => {
  assert.deepEqual(parseNvidiaMemory('2048, 2000\r\n12288, 6006\r\n'), { total: 12288, free: 6006 });
  assert.equal(parseNvidiaMemory('[N/A], [N/A]'), undefined);
  assert.equal(hasRoomForParakeet(undefined, false), false);
  assert.equal(hasRoomForParakeet({ total: 12288, free: 2000 }, false), false);
  assert.equal(hasRoomForParakeet({ total: 12288, free: 2000 }, true), true);
  assert.equal(hasRoomForParakeet({ total: 12288, free: 900 }, true), false);
});
