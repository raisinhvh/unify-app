'use strict';

// Demo workflow: exercises most card elements. Runtime: Node 18+.

const fs = require('node:fs');
const path = require('node:path');
const wf = require('unify-workflow');

const PNG = Buffer.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
  0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137,
  0, 0, 0, 13, 73, 68, 65, 84, 120, 218, 99, 252, 207, 192, 80,
  15, 0, 4, 133, 1, 128, 132, 169, 140, 33, 0, 0, 0, 0, 73,
  69, 78, 68, 174, 66, 96, 130,
]);

const args = wf.inputs();
const title = String(args.title || 'Node demo');
const frameCount = Math.max(1, Math.min(Number(args.frames) || 3, 3));
const outputDir = wf.runDir();
fs.mkdirSync(outputDir, { recursive: true });

function writePng(name) {
  const file = path.join(outputDir, name);
  fs.writeFileSync(file, PNG);
  return file;
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const before = writePng('before.png');
const after = writePng('after.png');
const frames = [];
for (let index = 0; index < frameCount; index += 1) {
  frames.push(writePng(`frame-${index + 1}.png`));
}

wf.text('text', `${title}: building a tiny contact sheet.`);
wf.hideLog();

const steps = new wf.Steps('steps', ['Prepare', 'Render', 'Finish']);
const sub = steps.sub(1, ['Encode', 'Composite']);
steps.start(0);
sleep(100);
steps.done(0, '0.1 s');
steps.start(1);
sub.start(0);
sleep(50);
sub.done(0, 'png');
sub.start(1);
sub.fail(1, 'demo failure');
steps.fail(1, '1 of 2 failed');
steps.start(2);
steps.skip(2);

const bar = new wf.Progress('progress', 'Rendering frames', frameCount);
for (let index = 1; index <= frameCount; index += 1) {
  bar.update(index, '20/s', `${((frameCount - index) * 0.05).toFixed(2)}s`);
  sleep(50);
}

const stages = new wf.Progress('stages', 'Pipeline', ['Load', 'Render', 'Save']);
for (let index = 0; index < 3; index += 1) {
  stages.stage(index);
  sleep(50);
}

const items = new wf.Items('items', ['alpha', 'beta', 'gamma']);
items.start('alpha');
items.progress('alpha', 0.6);
items.done('alpha', '0.2 s');
items.start('beta');
sleep(50);
items.fail('beta', 'exploded');
items.start('gamma');
items.progress('gamma', 0.4);

const chart = new wf.Chart('chart', 'Throughput', ['in', 'out'], 'MB/s', 10);
for (let index = 0; index < 5; index += 1) {
  chart.add('in', index * 2);
  chart.add('out', index + 1);
  sleep(20);
}

wf.preview('preview', frames[0], 'Frame 1', '512 x 512', true, 'Live');
wf.gallery('gallery', frames, frames.map((frame, index) => `Frame ${index + 1}`));
wf.candidates('candidates', [
  { src: frames[0], score: '0.92', state: 'best' },
  { src: frames[frames.length - 1], score: '0.71', state: 'candidate' },
], 'Picks');
wf.compare('compare', before, after, 'slider', 'Before', 'After', 'Placeholder pair');
wf.stats('stats', [
  { label: 'Frames', value: String(frameCount), delta: '+0', tone: 'neutral', trend: [1, 2, 3] },
  { label: 'Failed', value: '1', delta: '+1', tone: 'error' },
]);
wf.notice('notice', 'waiting', 'Demo cooldown', Date.now() + 5000);
wf.table('table', ['Name', 'State', 'Time'], [
  ['alpha', { text: 'done', state: 'done' }, '0.2 s'],
  ['beta', { text: 'failed', state: 'failed' }, '0.1 s'],
]);
wf.properties('properties', [
  { key: 'Runtime', value: 'node', copy: true },
  { key: 'Frames', value: String(frameCount) },
]);
wf.code('code', "console.log('demo');\n// second line", 'demo.js', 'javascript');
wf.files('files', [before, after]);
wf.row('row', { type: 'text', text: 'Left cell' }, { type: 'properties', items: [{ key: 'k', value: 'v' }] });
wf.set('scratch', { type: 'text', text: 'temporary' });
wf.remove('scratch');

wf.result(true, `${title}: ${frameCount} frame(s) written`, { frames: frameCount, output: after });
