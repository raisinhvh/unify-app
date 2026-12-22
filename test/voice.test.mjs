import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { build } from 'esbuild';
import { Segmenter } from '../dist/voice/segmenter.mjs';
import { Dictation, defaultVoiceCommands, liveText, splitVoiceCommands } from '../dist/voice/dictation.mjs';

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
    onDiscard: () => events.push('discard'),
  });
  return { segmenter, events };
}

/** A dictation whose transcriber answers only when told to. */
function recordDictation() {
  const events = [];
  const requests = [];
  const dictation = new Dictation(commands, (samples, live) => new Promise((resolve, reject) => {
    requests.push({ live, seconds: samples.length / 16_000, resolve, reject });
  }), {
    onText: (target, utterance, text) => events.push(['text', target, utterance, text]),
    onResult: (target, utterance, parts) => events.push(['result', target, utterance, parts]),
    onStopped: error => events.push(['stopped', error]),
  });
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
