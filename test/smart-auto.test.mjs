import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { MAX_RANKS, MIN_SAMPLES, cleanMessage, labelSamples, normalizeRanks, parseComplexityModel, pickRank, rankLabel, readTimeline, samplesFromTimeline, scoreComplexity, rateWords, trainComplexity, crossValidate } from '../dist/runtime/smartAuto.mjs';

test('ranges drop malformed entries and sort simplest first', () => {
  assert.deepEqual(normalizeRanks([{ model: ' Opus ', effort: 'high', upTo: 1 }, { model: '' }, null, 'Opus', { model: 'Flash', effort: ' ', upTo: 0.333 }]),
    [{ model: 'Flash', effort: undefined, upTo: 0.33 }, { model: 'Opus', effort: 'high', upTo: 1 }]);
  assert.deepEqual(normalizeRanks([{ model: 'A', upTo: 7 }, { model: 'B', upTo: -1 }]).map(rank => rank.upTo), [0, 1]);
  assert.deepEqual(normalizeRanks(undefined), []);
  assert.equal(normalizeRanks(Array.from({ length: 20 }, (_, index) => ({ model: `M${index}`, upTo: 1 }))).length, MAX_RANKS);
  assert.equal(rankLabel({ model: 'Opus', effort: 'high' }), 'Opus (high)');
  assert.equal(rankLabel({ model: 'Flash' }), 'Flash');
});

test('rankings saved before ranges are spread evenly with the smartest on top', () => {
  assert.deepEqual(normalizeRanks([{ model: 'Opus', note: 'hard' }, { model: 'Sonnet' }, { model: 'Flash' }]),
    [{ model: 'Flash', effort: undefined, upTo: 0.33 }, { model: 'Sonnet', effort: undefined, upTo: 0.67 }, { model: 'Opus', effort: undefined, upTo: 1 }]);
});

test('a score uses the first range that covers it, and the top range above every range', () => {
  const ranks = [{ model: 'Opus', upTo: 0.8 }, { model: 'Flash', upTo: 0.3 }];
  assert.equal(pickRank(ranks, 0).model, 'Flash');
  assert.equal(pickRank(ranks, 0.3).model, 'Flash');
  assert.equal(pickRank(ranks, 0.31).model, 'Opus');
  assert.equal(pickRank(ranks, 0.95).model, 'Opus');
  assert.equal(pickRank([], 0.5), undefined);
});

test('timelines become one sample per user message with the work that followed it', () => {
  const lines = [
    { op: 'init', subagents: {} },
    { op: 'add', item: { kind: 'note', text: 'fresh' } },
    { op: 'add', item: { kind: 'message', role: 'user', text: 'build the shop\n\n[Files: a.png]\nContext files:\n"a.png": "x"' } },
    { op: 'add', item: { kind: 'tool' } },
    { op: 'add', item: { kind: 'tool' } },
    { op: 'add', item: { kind: 'subagent' } },
    { op: 'add', item: { kind: 'message', role: 'assistant', text: 'x'.repeat(3000) } },
    { op: 'add', item: { kind: 'message', role: 'user', text: 'thanks' } },
    { op: 'set', index: 3, item: { kind: 'subagent' } },
    'not json',
  ].map(line => typeof line === 'string' ? line : JSON.stringify(line)).join('\n');
  const samples = samplesFromTimeline(readTimeline(lines, true));
  assert.deepEqual(samples.map(sample => [cleanMessage(sample.text), sample.first, sample.work]), [['build the shop', true, 23], ['thanks', false, 0]]);
  assert.equal(samplesFromTimeline(readTimeline(JSON.stringify({ timeline: [{ kind: 'message', role: 'user', text: 'hi' }] }), false)).length, 1);
});

test('labels run 0-1 on a log scale', () => {
  const labels = labelSamples([0, 1, 3, 7, 1000].map(work => ({ text: 'x', first: false, work })));
  assert.equal(labels[0], 0);
  assert.ok(labels[1] < labels[2] && labels[2] < labels[3]);
  assert.equal(labels[4], 1);
});

test('the trained model scores busy kinds of messages above light ones', () => {
  assert.throws(() => trainComplexity([{ text: 'hi', first: true, work: 0 }]), new RegExp(`at least ${MIN_SAMPLES}`));
  const samples = [];
  for (let index = 0; index < 60; index++) {
    samples.push({ text: `thanks looks good ${index}`, first: false, work: 0 });
    samples.push({ text: `implement the inventory system with saving and a shop ${index}`, first: index % 2 === 0, work: 40 });
  }
  const model = trainComplexity(samples, new Date('2026-01-01T00:00:00Z'));
  assert.equal(model.samples, 120);
  assert.equal(model.trainedAt, '2026-01-01T00:00:00.000Z');
  assert.ok(model.error < model.baselineError);
  const light = scoreComplexity(model, { text: 'thanks looks good', first: false });
  const heavy = scoreComplexity(model, { text: 'implement a crafting system with saving', first: false });
  assert.ok(light >= 0 && heavy <= 1 && light < heavy, `${light} < ${heavy}`);
  assert.deepEqual(parseComplexityModel(JSON.parse(JSON.stringify(model))), model);
  assert.equal(parseComplexityModel({ version: 1, weights: [] }), undefined);
});

test('word ratings anchor the score: taste is hardest, data entry easiest', () => {
  assert.equal(rateWords('the of and'), undefined);
  const anchor = text => rateWords(text)?.anchor ?? 0.3;
  const combat = anchor('Design a comprehensive combat system that is complete with parrying, dodging, vfx, and smooth visual feel');
  const plot = anchor('design a plot system that assigns a player upon joining');
  assert.ok(combat >= 0.57 && combat <= 0.68, `combat ${combat}`);
  assert.ok(plot >= 0.25 && plot <= 0.36, `plot ${plot}`);
  assert.ok(rateWords('sculpts')?.words.includes('sculpt'), 'suffixes are stripped');
  const samples = [];
  for (let index = 0; index < 30; index++) samples.push({ text: `message ${index}`, first: false, work: index });
  const model = trainComplexity(samples);
  const score = text => scoreComplexity(model, { text, first: false });
  const modeling = score('sculpt a low poly sword mesh');
  const design = score('polish the ui layout and animations');
  const entry = score('fill in these prices');
  assert.ok(modeling >= 0.65 && modeling <= 1, `${modeling}`);
  assert.ok(design >= 0.45 && design <= 0.8, `${design}`);
  assert.ok(entry <= 0.2, `${entry}`);
});

test('5-fold cross-validation predicts every message once and beats guessing on learnable data', () => {
  const samples = [];
  for (let index = 0; index < 50; index++) {
    samples.push({ text: `thanks ${index}`, first: false, work: 0 });
    samples.push({ text: `implement the shop system ${index}`, first: false, work: 30 });
  }
  const result = crossValidate(samples);
  assert.ok(result.error < result.baselineError, JSON.stringify(result));
  assert.ok(result.correlation > 0.5, JSON.stringify(result));
  const model = trainComplexity(samples);
  assert.equal(model.error, result.error);
});
