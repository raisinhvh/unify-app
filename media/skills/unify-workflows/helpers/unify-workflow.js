/**
 * Unify Workflows helper for Node 18+ (no dependencies).
 *
 * A workflow prints one JSON line per UI change:
 *
 *   ::unify::{"op":"set","id":"progress","element":{...}}
 *
 * Use the helpers below; they clamp values to the engine's limits and
 * coalesce repeated updates of one id to ten per second.
 *
 *   const wf = require('unify-workflow');
 *   wf.text('intro', 'Starting');
 *   const steps = new wf.Steps('steps', ['Load', 'Render']);
 *   steps.start(0);
 *   ...
 *   wf.result(true, 'Rendered 3 frames');
 */

'use strict';

const fs = require('node:fs');

const LINE_PREFIX = '::unify::';
const FLUSH_WINDOW_MS = 100;

const MAX_GALLERY_ITEMS = 4;
const MAX_CANDIDATE_ITEMS = 4;
const MAX_STAT_ITEMS = 4;
const MAX_STEPS = 20;
const MAX_SUB_STEPS = 12;
const MAX_QUEUE_ITEMS = 200;
const MAX_TABLE_ROWS = 50;
const MAX_TABLE_COLUMNS = 4;
const MAX_PROPERTY_ITEMS = 12;
const MAX_CODE_LINES = 40;
const MAX_CHART_SERIES = 3;
const MAX_CHART_POINTS = 200;
const MAX_TREND_POINTS = 40;
const MAX_FILE_ITEMS = 50;
const MAX_TEXT_CHARS = 2000;

const ITEM_STATES = ['pending', 'active', 'done', 'failed', 'skipped', 'cancelled'];
const TONES = ['info', 'success', 'warning', 'error', 'waiting'];
const CANDIDATE_STATES = ['running', 'candidate', 'best', 'rejected'];
const DELTA_TONES = ['ok', 'error', 'neutral'];
const COMPARE_MODES = ['slider', 'side'];
const ROW_TYPES = ['preview', 'compare', 'chart', 'stats', 'notice', 'text', 'properties', 'files'];
const ELEMENT_TYPES = [
  'steps', 'progress', 'text', 'preview', 'gallery', 'candidates', 'compare',
  'stats', 'items', 'chart', 'notice', 'table', 'properties', 'code', 'files', 'row',
];

/** Set (or with remove = true, remove) operations keyed by element id. */
const pending = new Map();
let lastFlush = Date.now();
let timer = null;

function writeLine(message) {
  const line = LINE_PREFIX + JSON.stringify(message) + '\n';
  try {
    fs.writeSync(1, line);
  } catch (error) {
    try {
      process.stdout.write(line);
    } catch (ignored) {
      // Nowhere left to write; UI helpers must never throw.
    }
  }
}

function flush() {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  const queued = Array.from(pending.entries());
  pending.clear();
  lastFlush = Date.now();
  for (const [id, item] of queued) {
    if (item.remove) {
      writeLine({ op: 'remove', id });
    } else {
      writeLine({ op: 'set', id, element: item.element });
    }
  }
}

function scheduleFlush() {
  if (timer !== null) {
    return;
  }
  const delay = Math.max(0, FLUSH_WINDOW_MS - (Date.now() - lastFlush));
  timer = setTimeout(flush, delay);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
}

function queue(id, element) {
  pending.set(String(id), { remove: element === null, element });
  if (Date.now() - lastFlush >= FLUSH_WINDOW_MS) {
    flush();
  } else {
    scheduleFlush();
  }
}

process.on('exit', flush);

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

function inputs() {
  const raw = process.env.UNIFY_WORKFLOW_INPUTS;
  if (!raw) {
    return {};
  }
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (error) {
    return {};
  }
}

function runDir() {
  return process.env.UNIFY_WORKFLOW_RUN_DIR || '';
}

function workflowDir() {
  return process.env.UNIFY_WORKFLOW_DIR || '';
}

// ---------------------------------------------------------------------------
// Low-level operations
// ---------------------------------------------------------------------------

function set(id, element) {
  try {
    if (!element || typeof element !== 'object') {
      return;
    }
    if (!ELEMENT_TYPES.includes(element.type)) {
      return;
    }
    queue(id, element);
  } catch (error) {
    // Never kill the workflow for a UI helper.
  }
}

function remove(id) {
  try {
    queue(id, null);
  } catch (error) {
    // Never kill the workflow for a UI helper.
  }
}

function hideLog() {
  writeLine({ op: 'log', hidden: true });
}

function showLog() {
  writeLine({ op: 'log', hidden: false });
}

function result(ok, summary, outputs) {
  try {
    flush();
    const message = { op: 'result', ok: Boolean(ok), summary: String(summary) };
    if (outputs !== undefined && outputs !== null) {
      message.outputs = outputs;
    }
    writeLine(message);
  } catch (error) {
    // Never kill the workflow for a UI helper.
  }
}

// ---------------------------------------------------------------------------
// Coercion helpers
// ---------------------------------------------------------------------------

function asText(value, limit = MAX_TEXT_CHARS) {
  try {
    return String(value).slice(0, limit);
  } catch (error) {
    return '';
  }
}

function asNumber(value, fallback = 0) {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, asNumber(value, low)));
}

function asArray(value) {
  if (Array.isArray(value)) {
    return value;
  }
  if (value === undefined || value === null) {
    return [];
  }
  return [value];
}

function asState(value, fallback = 'pending') {
  return ITEM_STATES.includes(value) ? value : fallback;
}

function makeStep(label, state = 'pending', detail, children) {
  const item = { label: asText(label), state: asState(state) };
  if (detail !== undefined && detail !== null) {
    item.detail = asText(detail);
  }
  if (children !== undefined) {
    item.children = children.slice(0, MAX_SUB_STEPS);
  }
  return item;
}

function asSource(value) {
  return typeof value === 'string' && value ? value : null;
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

class Steps {
  constructor(id, labels) {
    this.id = String(id);
    this.parent = null;
    this.parentIndex = -1;
    this.items = asArray(labels).slice(0, MAX_STEPS).map(label => makeStep(label));
    this.emit();
  }

  emit() {
    set(this.id, { type: 'steps', items: this.items });
  }

  item(index) {
    const position = Number(index);
    if (!Number.isInteger(position) || position < 0 || position >= this.items.length) {
      return null;
    }
    return this.items[position];
  }

  start(index) {
    const item = this.item(index);
    if (!item) {
      return;
    }
    item.state = 'active';
    this.emit();
  }

  done(index, detail) {
    const item = this.item(index);
    if (!item) {
      return;
    }
    item.state = 'done';
    if (detail !== undefined && detail !== null) {
      item.detail = asText(detail);
    }
    this.emit();
  }

  fail(index, detail) {
    const item = this.item(index);
    if (!item) {
      return;
    }
    item.state = 'failed';
    if (detail !== undefined && detail !== null) {
      item.detail = asText(detail);
    }
    this.emit();
  }

  skip(index) {
    const item = this.item(index);
    if (!item) {
      return;
    }
    item.state = 'skipped';
    this.emit();
  }

  sub(index, labels) {
    const item = this.item(index);
    if (!item) {
      return new Steps(`${this.id}-sub`, []);
    }
    return new SubSteps(this, Number(index), labels);
  }
}

class SubSteps {
  constructor(parent, parentIndex, labels) {
    this.id = parent.id;
    this.parent = parent;
    this.parentIndex = parentIndex;
    this.items = asArray(labels).slice(0, MAX_SUB_STEPS).map(label => makeStep(label));
    this.emit();
  }

  emit() {
    const parentItem = this.parent.item(this.parentIndex);
    if (!parentItem) {
      return;
    }
    parentItem.children = this.items.slice(0, MAX_SUB_STEPS);
    this.parent.emit();
  }

  item(index) {
    const position = Number(index);
    if (!Number.isInteger(position) || position < 0 || position >= this.items.length) {
      return null;
    }
    return this.items[position];
  }

  start(index) {
    const item = this.item(index);
    if (!item) {
      return;
    }
    item.state = 'active';
    this.emit();
  }

  done(index, detail) {
    const item = this.item(index);
    if (!item) {
      return;
    }
    item.state = 'done';
    if (detail !== undefined && detail !== null) {
      item.detail = asText(detail);
    }
    this.emit();
  }

  fail(index, detail) {
    const item = this.item(index);
    if (!item) {
      return;
    }
    item.state = 'failed';
    if (detail !== undefined && detail !== null) {
      item.detail = asText(detail);
    }
    this.emit();
  }

  skip(index) {
    const item = this.item(index);
    if (!item) {
      return;
    }
    item.state = 'skipped';
    this.emit();
  }

  sub(index, labels) {
    const item = this.item(index);
    if (!item) {
      return new Steps(`${this.id}-sub`, []);
    }
    return new SubSteps(this, Number(index), labels);
  }
}

// ---------------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------------

class Progress {
  /** `max` may be a number or an array of segment labels. */
  constructor(id, label, max = 100) {
    this.id = String(id);
    this.label = asText(label);
    this.rate = undefined;
    this.eta = undefined;
    if (Array.isArray(max)) {
      const labels = max.slice(0, MAX_STEPS);
      this.segments = labels.map(item => ({ label: asText(item), state: 'pending' }));
      this.max = Math.max(1, this.segments.length);
      this.value = 0;
    } else {
      this.segments = null;
      this.max = clamp(max, 1, 1e12);
      this.value = 0;
    }
    this.emit();
  }

  emit() {
    const element = {
      type: 'progress',
      label: this.label,
      value: this.value,
      max: this.max,
    };
    if (this.segments) {
      element.segments = this.segments;
    }
    if (this.rate !== undefined) {
      element.rate = this.rate;
    }
    if (this.eta !== undefined) {
      element.eta = this.eta;
    }
    set(this.id, element);
  }

  update(value, rate, eta) {
    this.value = clamp(value, 0, this.max);
    if (rate !== undefined && rate !== null) {
      this.rate = asText(rate);
    }
    if (eta !== undefined && eta !== null) {
      this.eta = asText(eta);
    }
    this.emit();
  }

  stage(index) {
    const position = Number(index);
    if (!Number.isFinite(position)) {
      return;
    }
    if (!this.segments) {
      this.update(position);
      return;
    }
    for (let i = 0; i < this.segments.length; i += 1) {
      if (i < position) {
        this.segments[i].state = 'done';
      } else if (i === position) {
        this.segments[i].state = 'active';
      } else {
        this.segments[i].state = 'pending';
      }
    }
    this.value = clamp(position, 0, this.max);
    this.emit();
  }
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

class Items {
  constructor(id, names) {
    this.id = String(id);
    this.items = [];
    for (const name of asArray(names)) {
      this.append(name);
    }
    this.emit();
  }

  append(name) {
    if (this.items.length >= MAX_QUEUE_ITEMS) {
      return null;
    }
    const item = { name: asText(name), state: 'pending' };
    this.items.push(item);
    return item;
  }

  find(name) {
    const wanted = asText(name);
    for (const item of this.items) {
      if (item.name === wanted) {
        return item;
      }
    }
    return this.append(wanted);
  }

  emit() {
    const done = this.items.filter(item => item.state === 'done').length;
    const failed = this.items.filter(item => item.state === 'failed').length;
    let summary = `${done} / ${this.items.length} done`;
    if (failed > 0) {
      summary += ` \u00b7 ${failed} failed`;
    }
    set(this.id, {
      type: 'items',
      summary,
      done,
      total: this.items.length,
      items: this.items,
    });
  }

  add(name) {
    this.append(name);
    this.emit();
  }

  start(name) {
    const item = this.find(name);
    if (!item) {
      return;
    }
    item.state = 'active';
    delete item.progress;
    this.emit();
  }

  progress(name, value) {
    const item = this.find(name);
    if (!item) {
      return;
    }
    item.state = 'active';
    item.progress = clamp(value, 0, 1);
    this.emit();
  }

  done(name, value) {
    const item = this.find(name);
    if (!item) {
      return;
    }
    item.state = 'done';
    delete item.progress;
    if (value !== undefined && value !== null) {
      item.value = asText(value);
    }
    this.emit();
  }

  fail(name, value) {
    const item = this.find(name);
    if (!item) {
      return;
    }
    item.state = 'failed';
    delete item.progress;
    if (value !== undefined && value !== null) {
      item.value = asText(value);
    }
    this.emit();
  }
}

// ---------------------------------------------------------------------------
// Chart
// ---------------------------------------------------------------------------

class Chart {
  constructor(id, label, seriesNames, unit, target) {
    this.id = String(id);
    this.label = asText(label);
    this.unit = unit === undefined || unit === null ? undefined : asText(unit);
    this.target = target === undefined || target === null ? undefined : asNumber(target, 0);
    this.series = asArray(seriesNames).slice(0, MAX_CHART_SERIES).map(name => ({ name: asText(name), points: [] }));
    this.value = undefined;
    this.emit();
  }

  emit() {
    const element = { type: 'chart', label: this.label, series: this.series };
    if (this.unit !== undefined) {
      element.unit = this.unit;
    }
    if (this.target !== undefined) {
      element.target = this.target;
    }
    if (this.value !== undefined) {
      element.value = this.value;
    }
    set(this.id, element);
  }

  add(series, y) {
    let target = null;
    if (typeof series === 'number') {
      target = this.series[series] || null;
    } else {
      target = this.series.find(item => item.name === asText(series)) || null;
    }
    const value = Number(y);
    if (!target || !Number.isFinite(value)) {
      return;
    }
    target.points.push(value);
    target.points = target.points.slice(-MAX_CHART_POINTS);
    this.value = asText(y);
    this.emit();
  }
}

// ---------------------------------------------------------------------------
// One-call helpers
// ---------------------------------------------------------------------------

function text(id, value) {
  set(id, { type: 'text', text: asText(value) });
}

function preview(id, src, caption, meta, live, liveLabel) {
  const source = asSource(src);
  if (!source) {
    return;
  }
  const element = { type: 'preview', src: source };
  if (caption !== undefined && caption !== null) {
    element.caption = asText(caption);
  }
  if (meta !== undefined && meta !== null) {
    element.meta = asText(meta);
  }
  if (live) {
    element.live = true;
    element.liveLabel = liveLabel === undefined || liveLabel === null ? 'Live' : asText(liveLabel);
  }
  set(id, element);
}

function gallery(id, srcs, captions) {
  const sources = asArray(srcs).slice(0, MAX_GALLERY_ITEMS);
  const labels = asArray(captions);
  const items = [];
  sources.forEach((src, index) => {
    const source = asSource(src);
    if (!source) {
      return;
    }
    const item = { src: source };
    if (index < labels.length && labels[index] !== undefined && labels[index] !== null) {
      item.caption = asText(labels[index]);
    }
    items.push(item);
  });
  if (items.length === 0) {
    return;
  }
  set(id, { type: 'gallery', items });
}

function candidates(id, entries, label) {
  const items = [];
  for (const entry of asArray(entries).slice(0, MAX_CANDIDATE_ITEMS)) {
    const value = typeof entry === 'string' ? { src: entry } : entry;
    if (!value || typeof value !== 'object') {
      continue;
    }
    const source = asSource(value.src);
    if (!source) {
      continue;
    }
    const item = { src: source, state: CANDIDATE_STATES.includes(value.state) ? value.state : 'candidate' };
    if (value.score !== undefined && value.score !== null) {
      item.score = asText(value.score);
    }
    items.push(item);
  }
  if (items.length === 0) {
    return;
  }
  const element = { type: 'candidates', items };
  if (label !== undefined && label !== null) {
    element.label = asText(label);
  }
  set(id, element);
}

function compare(id, before, after, mode, beforeLabel, afterLabel, caption) {
  const beforeSource = asSource(before);
  const afterSource = asSource(after);
  if (!beforeSource || !afterSource) {
    return;
  }
  const element = { type: 'compare', before: beforeSource, after: afterSource };
  if (COMPARE_MODES.includes(mode)) {
    element.mode = mode;
  }
  if (beforeLabel !== undefined && beforeLabel !== null) {
    element.beforeLabel = asText(beforeLabel);
  }
  if (afterLabel !== undefined && afterLabel !== null) {
    element.afterLabel = asText(afterLabel);
  }
  if (caption !== undefined && caption !== null) {
    element.caption = asText(caption);
  }
  set(id, element);
}

function stats(id, entries) {
  let list = entries;
  if (list && typeof list === 'object' && !Array.isArray(list)) {
    list = Object.entries(list).map(([label, value]) => ({ label, value }));
  }
  const items = [];
  for (const entry of asArray(list).slice(0, MAX_STAT_ITEMS)) {
    if (!entry || typeof entry !== 'object' || entry.label === undefined) {
      continue;
    }
    const item = { label: asText(entry.label), value: asText(entry.value === undefined ? '' : entry.value) };
    if (entry.delta !== undefined && entry.delta !== null) {
      item.delta = asText(entry.delta);
    }
    if (DELTA_TONES.includes(entry.tone)) {
      item.tone = entry.tone;
    }
    if (Array.isArray(entry.trend)) {
      item.trend = entry.trend.map(point => asNumber(point, 0)).slice(-MAX_TREND_POINTS);
    }
    items.push(item);
  }
  if (items.length === 0) {
    return;
  }
  set(id, { type: 'stats', items });
}

function notice(id, tone, value, until) {
  const element = {
    type: 'notice',
    tone: TONES.includes(tone) ? tone : 'info',
    text: asText(value),
  };
  if (until !== undefined && until !== null) {
    const timestamp = asNumber(until, 0);
    if (timestamp > 0) {
      element.until = Math.trunc(timestamp);
    }
  }
  set(id, element);
}

function table(id, columns, rows) {
  const cleanColumns = asArray(columns).slice(0, MAX_TABLE_COLUMNS).map(column => asText(column));
  if (cleanColumns.length === 0) {
    return;
  }
  const cleanRows = [];
  for (const row of asArray(rows).slice(0, MAX_TABLE_ROWS)) {
    if (!Array.isArray(row)) {
      continue;
    }
    cleanRows.push(row.map(cell => {
      if (cell && typeof cell === 'object') {
        return { text: asText(cell.text === undefined ? '' : cell.text), state: asState(cell.state) };
      }
      return asText(cell);
    }));
  }
  set(id, { type: 'table', columns: cleanColumns, rows: cleanRows });
}

function properties(id, entries) {
  let list = entries;
  if (list && typeof list === 'object' && !Array.isArray(list)) {
    list = Object.entries(list).map(([key, value]) => ({ key, value }));
  }
  const items = [];
  for (const entry of asArray(list).slice(0, MAX_PROPERTY_ITEMS)) {
    if (!entry || typeof entry !== 'object' || entry.key === undefined) {
      continue;
    }
    const item = { key: asText(entry.key), value: asText(entry.value === undefined ? '' : entry.value) };
    if (entry.copy) {
      item.copy = true;
    }
    items.push(item);
  }
  if (items.length === 0) {
    return;
  }
  set(id, { type: 'properties', items });
}

function code(id, value, path, language, diff, additions, deletions) {
  const lines = asText(value, 1000000).split('\n').slice(0, MAX_CODE_LINES);
  const element = { type: 'code', text: lines.join('\n') };
  if (path !== undefined && path !== null) {
    element.path = asText(path);
  }
  if (language !== undefined && language !== null) {
    element.language = asText(language);
  }
  if (diff) {
    element.diff = true;
    if (additions !== undefined && additions !== null) {
      element.additions = Math.trunc(clamp(additions, 0, 1000000));
    }
    if (deletions !== undefined && deletions !== null) {
      element.deletions = Math.trunc(clamp(deletions, 0, 1000000));
    }
  }
  set(id, element);
}

function files(id, entries) {
  const items = [];
  for (const entry of asArray(entries).slice(0, MAX_FILE_ITEMS)) {
    const value = typeof entry === 'string' ? { path: entry } : entry;
    if (!value || typeof value !== 'object') {
      continue;
    }
    const source = asSource(value.path);
    if (!source) {
      continue;
    }
    const item = { path: source };
    if (value.size !== undefined && value.size !== null) {
      item.size = Math.trunc(clamp(value.size, 0, 1e15));
    }
    items.push(item);
  }
  if (items.length === 0) {
    return;
  }
  set(id, { type: 'files', items });
}

function row(id, left, right) {
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') {
    return;
  }
  if (!ROW_TYPES.includes(left.type) || !ROW_TYPES.includes(right.type)) {
    return;
  }
  set(id, { type: 'row', items: [left, right] });
}

module.exports = {
  inputs,
  runDir,
  workflowDir,
  set,
  remove,
  hideLog,
  showLog,
  result,
  flush,
  Steps,
  Progress,
  Items,
  Chart,
  text,
  preview,
  gallery,
  candidates,
  compare,
  stats,
  notice,
  table,
  properties,
  code,
  files,
  row,
};
