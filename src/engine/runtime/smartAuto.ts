/**
 * Smart Auto: a small local model scores each message's task complexity from 0 (trivial) to 1 (hardest), and the
 * user's ranges map that score to a model + effort. The model is a logistic regression over hashed words, trained on
 * the user's past chats: a message's label is how much work followed it (tool calls, subagents, reply length).
 * No vscode import, so tests load it on its own.
 */

import { COMPLEXITY_LEXICON } from './complexityLexicon';

/** The model picker id for Smart Auto. Configured models may not use this name. */
export const SMART_AUTO = 'Smart Auto';
export const MAX_RANKS = 12;
/** Fewest past messages training accepts. */
export const MIN_SAMPLES = 20;
const BUCKETS = 4096;
/** How the regression trains. Defaults picked by 5-fold cross-validation on real chats (see crossValidate). */
export interface FitOptions { epochs: number; rate: number; l2: number }
export const FIT_DEFAULTS: FitOptions = { epochs: 20, rate: 0.05, l2: 1e-3 };
const FOLDS = 5;
/** One subagent counts as this many tool calls of work. */
const SUBAGENT_WORK = 10;
/** Reply characters that count as one tool call of work. */
const REPLY_CHARS_PER_WORK = 1500;
/** Work at this percentile of the user's history scores 1. */
const TOP_PERCENTILE = 0.95;
const QUANTILES = 21;

/** Handles messages whose complexity is at most `upTo` (0-1). */
export interface SmartAutoRank { model: string; effort?: string; upTo: number }

const roundRange = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;

/**
 * Drops malformed entries from the unify.smartAutoRanks setting and sorts them simplest first. Entries saved before
 * ranges (smartest first, no `upTo`) are spread evenly over 0-1 with the smartest on top.
 */
export function normalizeRanks(value: unknown): SmartAutoRank[] {
  if (!Array.isArray(value)) return [];
  const text = (item: unknown): string | undefined => typeof item === 'string' && item.trim() ? item.trim() : undefined;
  const entries = value.flatMap(item => {
    const fields = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const model = text(fields.model);
    const upTo = typeof fields.upTo === 'number' && Number.isFinite(fields.upTo) ? roundRange(fields.upTo) : undefined;
    return model ? [{ model, effort: text(fields.effort), upTo }] : [];
  }).slice(0, MAX_RANKS);
  const legacy = entries.length > 0 && entries.every(entry => entry.upTo === undefined);
  const ranks = (legacy ? [...entries].reverse() : entries)
    .map((entry, index, list) => ({ model: entry.model, effort: entry.effort, upTo: entry.upTo ?? roundRange((index + 1) / list.length) }));
  return ranks.sort((a, b) => a.upTo - b.upTo);
}

export function rankLabel(rank: Pick<SmartAutoRank, 'model' | 'effort'>): string {
  return rank.effort ? `${rank.model} (${rank.effort})` : rank.model;
}

/** The first range (simplest first) that covers the score; a score above every range gets the top one. */
export function pickRank<T extends SmartAutoRank>(ranks: T[], score: number): T | undefined {
  const sorted = [...ranks].sort((a, b) => a.upTo - b.upTo);
  return sorted.find(rank => score <= rank.upTo) ?? sorted[sorted.length - 1];
}

// ---------------------------------------------------------------------------------------------------------------
// The complexity model

export interface ComplexityModel {
  version: 1;
  buckets: number;
  /** One weight per hashed bucket, then the dense features, then the bias. */
  weights: number[];
  samples: number;
  trainedAt: string;
  /** Mean absolute error on held-out messages, and that of always guessing the average (lower is better). */
  error?: number;
  baselineError?: number;
  /** Held-out rank correlation with real work (0 = no better than chance, 1 = perfect order). */
  correlation?: number;
  /** Raw training scores at every 5th percentile; scores are reported as percentiles of these. */
  quantiles?: number[];
}

export interface ComplexityInput {
  text: string;
  /** The first message of a chat. */
  first: boolean;
}

export interface ChatSample extends ComplexityInput {
  /** How much work followed the message, in tool calls. */
  work: number;
}

interface Feature { index: number; value: number }

const DENSE = 5;

function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }
  return (value >>> 0) % BUCKETS;
}

/** The message as the user typed it: no attached-file context. */
export function cleanMessage(text: string): string {
  return text.split(/\nContext files:\n/)[0].replace(/\[Files: [^\]]*\]/g, '').trim();
}

/** Hashed words and word pairs (scaled so long messages don't dominate), plus a few shape features and a bias. */
export function featurize(input: ComplexityInput): Feature[] {
  const raw = input.text;
  const text = cleanMessage(raw);
  const words = text.toLowerCase().match(/[a-z0-9_]+/g) ?? [];
  const counts = new Map<number, number>();
  const add = (token: string): void => { const index = hash(token); counts.set(index, (counts.get(index) ?? 0) + 1); };
  words.forEach((word, index) => {
    add(word);
    if (index > 0) add(`${words[index - 1]} ${word}`);
  });
  const scale = 1 / Math.sqrt(Math.max(1, words.length));
  const features: Feature[] = [...counts].map(([index, count]) => ({ index, value: count * scale }));
  const dense = [
    Math.log1p(text.length) / 8,
    Math.log1p(text.split('\n').length) / 3,
    /\[Files: |Context files:/.test(raw) ? 1 : 0,
    /```|\b\w+\.(ts|tsx|js|luau|lua|py|json|css|md)\b/.test(text) ? 1 : 0,
    input.first ? 1 : 0,
  ];
  dense.forEach((value, index) => { if (value) features.push({ index: BUCKETS + index, value }); });
  features.push({ index: BUCKETS + DENSE, value: 1 });
  return features;
}

const sigmoid = (value: number): number => 1 / (1 + Math.exp(-value));

/** The regression's own output: predicted work, 0-1. */
function rawScore(model: ComplexityModel, input: ComplexityInput): number {
  let sum = 0;
  for (const feature of featurize(input)) sum += (model.weights[feature.index] ?? 0) * feature.value;
  return sigmoid(sum);
}

/**
 * The user's sense of how hard a message is comes from the words in it (COMPLEXITY_LEXICON: taste is hardest). Work
 * volume alone can't see taste (a design tweak can take few tool calls and still need the best model), so a message
 * is scored around its words' rating and the learned model only moves it within ANCHOR_SPREAD.
 */
/** How many of the highest-rated words make up a message's rating. */
const TOP_WORDS = 3;
/** Where a message with no rated words starts: an ordinary task (a plain gameplay system scores about 0.3). */
const DEFAULT_ANCHOR = 0.3;
/**
 * How far the learned score can move a message from its anchor, either way. Kept small: the learned score measures how
 * much work followed a message, which only loosely tracks how hard it is (5-fold rank correlation about 0.4).
 */
const ANCHOR_SPREAD = 0.1;
const SUFFIXES = ['ies', 'es', 's', 'ing', 'ed', 'ly', 'er'];

/** The lexicon key for a word: as typed, or with a common suffix removed (and an "e" restored: dodging → dodge). */
function lexiconKey(word: string): string | undefined {
  if (COMPLEXITY_LEXICON[word] !== undefined) return word;
  for (const suffix of SUFFIXES) {
    if (!word.endsWith(suffix) || word.length - suffix.length < 2) continue;
    const stem = word.slice(0, -suffix.length);
    const candidates = suffix === 'ies' ? [`${stem}y`] : [stem, `${stem}e`, stem.replace(/(.)\1$/, '$1')];
    const found = candidates.find(candidate => COMPLEXITY_LEXICON[candidate] !== undefined);
    if (found) return found;
  }
  return undefined;
}

/**
 * The message's rating from COMPLEXITY_LEXICON: the average of its TOP_WORDS highest-rated words and two-word phrases,
 * with those words (hardest first). Undefined when no word is rated.
 */
export function rateWords(text: string): { anchor: number; words: string[] } | undefined {
  const words = cleanMessage(text).toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const found = new Map<string, number>();
  // A matched phrase stands in for its two words.
  for (let index = 0; index < words.length; index++) {
    const phrase = index + 1 < words.length ? `${words[index]} ${words[index + 1]}` : '';
    if (phrase && COMPLEXITY_LEXICON[phrase] !== undefined) {
      found.set(phrase, COMPLEXITY_LEXICON[phrase]);
      index++;
      continue;
    }
    const key = lexiconKey(words[index]);
    if (key) found.set(key, COMPLEXITY_LEXICON[key]);
  }
  const top = [...found].sort((a, b) => b[1] - a[1]).slice(0, TOP_WORDS);
  if (!top.length) return undefined;
  const anchor = top.reduce((sum, [, rating]) => sum + rating, 0) / top.length;
  return { anchor, words: top.map(([word]) => word) };
}

/** The learned score alone: the share of the user's past messages this one scores above. */
function learnedComplexity(model: ComplexityModel, input: ComplexityInput): number {
  const raw = rawScore(model, input);
  const points = model.quantiles;
  if (!points || points.length < 2) return raw;
  if (raw <= points[0]) return 0;
  const last = points.length - 1;
  if (raw >= points[last]) return 1;
  const upper = points.findIndex(point => point >= raw);
  const lower = upper - 1;
  const span = points[upper] - points[lower];
  const within = span > 0 ? (raw - points[lower]) / span : 0.5;
  return (lower + within) / last;
}

/** The message's complexity, 0-1: its words' rating (or DEFAULT_ANCHOR) nudged by the learned score. */
export function scoreComplexity(model: ComplexityModel, input: ComplexityInput): number {
  const learned = learnedComplexity(model, input);
  const rated = rateWords(input.text);
  const score = (rated?.anchor ?? DEFAULT_ANCHOR) + (learned - 0.5) * 2 * ANCHOR_SPREAD;
  return Math.round(Math.min(1, Math.max(0, score)) * 1000) / 1000;
}

/** Checks a saved model file. */
export function parseComplexityModel(value: unknown): ComplexityModel | undefined {
  const model = value && typeof value === 'object' ? value as ComplexityModel : undefined;
  return model?.version === 1 && model.buckets === BUCKETS && Array.isArray(model.weights) && model.weights.length === BUCKETS + DENSE + 1 ? model : undefined;
}

/** Items and subagents from a saved timeline: a `.timeline.jsonl` log or a legacy `.timeline.json` file. */
export function readTimeline(text: string, jsonl: boolean): unknown[] {
  if (!jsonl) {
    const parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) return parsed;
    const timeline = parsed && typeof parsed === 'object' ? (parsed as { timeline?: unknown }).timeline : undefined;
    return Array.isArray(timeline) ? timeline : [];
  }
  let items: unknown[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let record: { op?: string; item?: unknown; index?: number };
    try { record = JSON.parse(line) as typeof record; } catch { continue; }
    if (record.op === 'init') items = [];
    else if (record.op === 'add') items.push(record.item);
    else if (record.op === 'set' && typeof record.index === 'number') items[record.index] = record.item;
  }
  return items;
}

/** One sample per user message: its text and the work done before the next user message. */
export function samplesFromTimeline(items: unknown[]): ChatSample[] {
  const samples: ChatSample[] = [];
  let current: ChatSample | undefined;
  for (const value of items) {
    const item = value && typeof value === 'object' ? value as { kind?: string; role?: string; text?: unknown } : {};
    if (item.kind === 'message' && item.role === 'user' && typeof item.text === 'string') {
      current = { text: item.text, first: samples.length === 0, work: 0 };
      if (cleanMessage(item.text)) samples.push(current);
    } else if (!current) continue;
    else if (item.kind === 'tool') current.work += 1;
    else if (item.kind === 'subagent') current.work += SUBAGENT_WORK;
    else if (item.kind === 'message' && item.role === 'assistant' && typeof item.text === 'string') current.work += item.text.length / REPLY_CHARS_PER_WORK;
  }
  return samples;
}

/** Work mapped to 0-1 on a log scale, where the user's top 5% of messages score 1. */
export function labelSamples(samples: ChatSample[]): number[] {
  const logs = samples.map(sample => Math.log1p(sample.work));
  const sorted = [...logs].sort((a, b) => a - b);
  const top = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * TOP_PERCENTILE))] || 1;
  return logs.map(value => Math.min(1, value / top));
}

/** A fixed-seed shuffle, so the same chats always train the same model. */
function shuffled<T>(items: T[], seed: number): T[] {
  const list = [...items];
  let state = seed >>> 0 || 1;
  for (let index = list.length - 1; index > 0; index--) {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5; state >>>= 0;
    const other = state % (index + 1);
    [list[index], list[other]] = [list[other], list[index]];
  }
  return list;
}

function fit(rows: { features: Feature[]; label: number }[], options: FitOptions = FIT_DEFAULTS): number[] {
  const weights = new Array<number>(BUCKETS + DENSE + 1).fill(0);
  for (let epoch = 0; epoch < options.epochs; epoch++) {
    const rate = options.rate / (1 + epoch * 0.1);
    for (const row of shuffled(rows, epoch + 1)) {
      let sum = 0;
      for (const feature of row.features) sum += weights[feature.index] * feature.value;
      const gradient = sigmoid(sum) - row.label;
      for (const feature of row.features) weights[feature.index] -= rate * (gradient * feature.value + options.l2 * weights[feature.index]);
    }
  }
  return weights;
}

/** Spearman rank correlation: 1 when the model orders messages exactly as their work does. */
function rankCorrelation(a: number[], b: number[]): number {
  const ranks = (values: number[]): number[] => {
    const order = values.map((value, index) => ({ value, index })).sort((x, y) => x.value - y.value);
    const result = new Array<number>(values.length);
    for (let start = 0; start < order.length;) {
      let end = start;
      while (end + 1 < order.length && order[end + 1].value === order[start].value) end++;
      for (let index = start; index <= end; index++) result[order[index].index] = (start + end) / 2;
      start = end + 1;
    }
    return result;
  };
  const x = ranks(a);
  const y = ranks(b);
  const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
  const mx = mean(x);
  const my = mean(y);
  let top = 0;
  let sx = 0;
  let sy = 0;
  x.forEach((value, index) => { top += (value - mx) * (y[index] - my); sx += (value - mx) ** 2; sy += (y[index] - my) ** 2; });
  return sx && sy ? top / Math.sqrt(sx * sy) : 0;
}

export interface CrossValidation {
  /** Mean absolute error on held-out messages, and that of always guessing the training mean. */
  error: number;
  baselineError: number;
  /** Rank correlation between held-out predictions and their real work. */
  correlation: number;
}

/** K-fold cross-validation: every message is predicted once by a model that never saw it. */
export function crossValidate(samples: ChatSample[], options: FitOptions = FIT_DEFAULTS, folds = FOLDS): CrossValidation {
  const labels = labelSamples(samples);
  const rows = shuffled(samples.map((sample, index) => ({ input: sample, features: featurize(sample), label: labels[index] })), 7);
  const predicted: number[] = [];
  const guessed: number[] = [];
  const actual: number[] = [];
  for (let fold = 0; fold < folds; fold++) {
    const train = rows.filter((_, index) => index % folds !== fold);
    const held = rows.filter((_, index) => index % folds === fold);
    const draft: ComplexityModel = { version: 1, buckets: BUCKETS, weights: fit(train, options), samples: train.length, trainedAt: '' };
    const mean = train.reduce((sum, row) => sum + row.label, 0) / Math.max(1, train.length);
    for (const row of held) {
      predicted.push(rawScore(draft, row.input));
      guessed.push(mean);
      actual.push(row.label);
    }
  }
  const meanError = (values: number[]): number => values.reduce((sum, value, index) => sum + Math.abs(value - actual[index]), 0) / Math.max(1, values.length);
  const round = (value: number): number => Math.round(value * 1000) / 1000;
  return { error: round(meanError(predicted)), baselineError: round(meanError(guessed)), correlation: round(rankCorrelation(predicted, actual)) };
}

/** Raw scores of the training messages at every 5th percentile, so a score reads as "harder than N% of past messages". */
function quantilesOf(model: ComplexityModel, inputs: ComplexityInput[]): number[] {
  const raw = inputs.map(input => rawScore(model, input)).sort((a, b) => a - b);
  return Array.from({ length: QUANTILES }, (_, index) => raw[Math.round(index / (QUANTILES - 1) * (raw.length - 1))]);
}

/** Trains on the samples. Reports 5-fold cross-validated error, then fits on everything. */
export function trainComplexity(samples: ChatSample[], now = new Date(), options: FitOptions = FIT_DEFAULTS): ComplexityModel {
  if (samples.length < MIN_SAMPLES) throw new Error(`Smart Auto needs at least ${MIN_SAMPLES} past messages to train on; found ${samples.length}.`);
  const labels = labelSamples(samples);
  const rows = samples.map((sample, index) => ({ input: sample, features: featurize(sample), label: labels[index] }));
  const validation = crossValidate(samples, options);
  const model: ComplexityModel = { version: 1, buckets: BUCKETS, weights: fit(rows, options), samples: rows.length, trainedAt: now.toISOString(),
    error: validation.error, baselineError: validation.baselineError, correlation: validation.correlation };
  model.quantiles = quantilesOf(model, rows.map(row => row.input));
  return model;
}
