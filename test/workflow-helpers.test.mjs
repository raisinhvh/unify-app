import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const testDir = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(testDir, '..');
const helpersDir = join(appRoot, 'media', 'skills', 'unify-workflows', 'helpers');
const fixturesDir = join(testDir, 'fixtures', 'workflows');
const LINE_PREFIX = '::unify::';

const LIMITS = {
  elements: 24,
  galleryItems: 4,
  candidateItems: 4,
  statItems: 4,
  steps: 20,
  subSteps: 12,
  queueItems: 200,
  tableRows: 50,
  tableColumns: 4,
  propertyItems: 12,
  codeLines: 40,
  chartSeries: 3,
  chartPoints: 200,
  trendPoints: 40,
  fileItems: 50,
  textChars: 2000,
};

const ITEM_STATES = new Set(['pending', 'active', 'done', 'failed', 'skipped', 'cancelled']);
const TONES = new Set(['info', 'success', 'warning', 'error', 'waiting']);
const CANDIDATE_STATES = new Set(['running', 'candidate', 'best', 'rejected']);
const DELTA_TONES = new Set(['ok', 'error', 'neutral']);
const COMPARE_MODES = new Set(['slider', 'side']);
const ROW_TYPES = new Set(['preview', 'compare', 'chart', 'stats', 'notice', 'text', 'properties', 'files']);
const ELEMENT_TYPES = new Set([
  'steps', 'progress', 'text', 'preview', 'gallery', 'candidates', 'compare',
  'stats', 'items', 'chart', 'notice', 'table', 'properties', 'code', 'files', 'row',
]);

function fail(where, message) {
  throw new Error(`${where}: ${message}`);
}

function expect(condition, where, message) {
  if (!condition) {
    fail(where, message);
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function expectArray(value, where, max) {
  expect(Array.isArray(value), where, 'expected an array');
  if (max !== undefined) {
    expect(value.length <= max, where, `expected at most ${max} items, got ${value.length}`);
  }
}

function expectString(value, where, max) {
  expect(typeof value === 'string', where, 'expected a string');
  if (max !== undefined) {
    expect(value.length <= max, where, `expected at most ${max} characters, got ${value.length}`);
  }
}

function expectOptionalString(value, where) {
  if (value !== undefined && value !== null) {
    expectString(value, where);
  }
}

function expectNumber(value, where) {
  expect(typeof value === 'number' && Number.isFinite(value), where, 'expected a finite number');
}

function expectState(value, where, states = ITEM_STATES) {
  expect(states.has(value), where, `unknown state ${JSON.stringify(value)}`);
}

function validateStep(step, where, allowChildren) {
  expect(isObject(step), where, 'expected a step object');
  expectString(step.label, `${where}.label`);
  expectState(step.state, `${where}.state`);
  expectOptionalString(step.detail, `${where}.detail`);
  if (allowChildren && step.children !== undefined) {
    expectArray(step.children, `${where}.children`, LIMITS.subSteps);
    step.children.forEach((child, index) => {
      validateStep(child, `${where}.children[${index}]`, false);
    });
  }
}

function validateRowElement(element, where) {
  expect(isObject(element), where, 'expected an element object');
  expect(ELEMENT_TYPES.has(element.type), `${where}.type`, `unknown element type ${JSON.stringify(element.type)}`);
  expect(element.type !== 'row', where, 'a row cannot contain another row');
  expect(ROW_TYPES.has(element.type), `${where}.type`, `${element.type} is not allowed in a row`);
  validateElement(element, where);
}

function validateElement(element, where) {
  expect(isObject(element), where, 'expected an element object');
  expect(ELEMENT_TYPES.has(element.type), `${where}.type`, `unknown element type ${JSON.stringify(element.type)}`);

  switch (element.type) {
    case 'steps': {
      expectArray(element.items, `${where}.items`, LIMITS.steps);
      element.items.forEach((step, index) => validateStep(step, `${where}.items[${index}]`, true));
      return;
    }
    case 'progress': {
      expectString(element.label, `${where}.label`);
      expectNumber(element.value, `${where}.value`);
      expect(element.value >= 0, `${where}.value`, 'expected a non-negative value');
      expectNumber(element.max, `${where}.max`);
      expect(element.max > 0, `${where}.max`, 'expected a positive max');
      if (element.segments !== undefined) {
        expectArray(element.segments, `${where}.segments`, LIMITS.steps);
        element.segments.forEach((segment, index) => {
          expectString(segment.label, `${where}.segments[${index}].label`);
          expectState(segment.state, `${where}.segments[${index}].state`);
        });
      }
      expectOptionalString(element.rate, `${where}.rate`);
      expectOptionalString(element.eta, `${where}.eta`);
      return;
    }
    case 'text': {
      expectString(element.text, `${where}.text`, LIMITS.textChars);
      return;
    }
    case 'preview': {
      expectString(element.src, `${where}.src`);
      expect(element.src.length > 0, `${where}.src`, 'expected a non-empty path');
      expectOptionalString(element.caption, `${where}.caption`);
      expectOptionalString(element.meta, `${where}.meta`);
      if (element.live !== undefined) {
        expect(typeof element.live === 'boolean', `${where}.live`, 'expected a boolean');
      }
      expectOptionalString(element.liveLabel, `${where}.liveLabel`);
      return;
    }
    case 'gallery': {
      expectArray(element.items, `${where}.items`, LIMITS.galleryItems);
      expect(element.items.length > 0, `${where}.items`, 'expected at least one item');
      element.items.forEach((item, index) => {
        expectString(item.src, `${where}.items[${index}].src`);
        expect(item.src.length > 0, `${where}.items[${index}].src`, 'expected a non-empty path');
        expectOptionalString(item.caption, `${where}.items[${index}].caption`);
      });
      return;
    }
    case 'candidates': {
      expectOptionalString(element.label, `${where}.label`);
      expectArray(element.items, `${where}.items`, LIMITS.candidateItems);
      expect(element.items.length > 0, `${where}.items`, 'expected at least one item');
      element.items.forEach((item, index) => {
        expectString(item.src, `${where}.items[${index}].src`);
        expect(item.src.length > 0, `${where}.items[${index}].src`, 'expected a non-empty path');
        expectState(item.state, `${where}.items[${index}].state`, CANDIDATE_STATES);
        expectOptionalString(item.score, `${where}.items[${index}].score`);
      });
      return;
    }
    case 'compare': {
      expectString(element.before, `${where}.before`);
      expectString(element.after, `${where}.after`);
      expect(element.before.length > 0, `${where}.before`, 'expected a non-empty path');
      expect(element.after.length > 0, `${where}.after`, 'expected a non-empty path');
      if (element.mode !== undefined) {
        expect(COMPARE_MODES.has(element.mode), `${where}.mode`, `unknown compare mode ${JSON.stringify(element.mode)}`);
      }
      expectOptionalString(element.beforeLabel, `${where}.beforeLabel`);
      expectOptionalString(element.afterLabel, `${where}.afterLabel`);
      expectOptionalString(element.caption, `${where}.caption`);
      return;
    }
    case 'stats': {
      expectArray(element.items, `${where}.items`, LIMITS.statItems);
      expect(element.items.length > 0, `${where}.items`, 'expected at least one stat');
      element.items.forEach((item, index) => {
        expectString(item.label, `${where}.items[${index}].label`);
        expectString(item.value, `${where}.items[${index}].value`);
        expectOptionalString(item.delta, `${where}.items[${index}].delta`);
        if (item.tone !== undefined) {
          expect(DELTA_TONES.has(item.tone), `${where}.items[${index}].tone`, `unknown tone ${JSON.stringify(item.tone)}`);
        }
        if (item.trend !== undefined) {
          expectArray(item.trend, `${where}.items[${index}].trend`, LIMITS.trendPoints);
          item.trend.forEach((point, pointIndex) => expectNumber(point, `${where}.items[${index}].trend[${pointIndex}]`));
        }
      });
      return;
    }
    case 'items': {
      expectArray(element.items, `${where}.items`, LIMITS.queueItems);
      if (element.summary !== undefined) {
        expectString(element.summary, `${where}.summary`);
      }
      if (element.done !== undefined) {
        expectNumber(element.done, `${where}.done`);
      }
      if (element.total !== undefined) {
        expectNumber(element.total, `${where}.total`);
      }
      element.items.forEach((item, index) => {
        expectString(item.name, `${where}.items[${index}].name`);
        expectState(item.state, `${where}.items[${index}].state`);
        expectOptionalString(item.value, `${where}.items[${index}].value`);
        if (item.progress !== undefined) {
          expectNumber(item.progress, `${where}.items[${index}].progress`);
          expect(item.progress >= 0 && item.progress <= 1, `${where}.items[${index}].progress`, 'expected 0..1');
        }
      });
      return;
    }
    case 'chart': {
      expectOptionalString(element.label, `${where}.label`);
      expectOptionalString(element.unit, `${where}.unit`);
      expectOptionalString(element.value, `${where}.value`);
      if (element.target !== undefined) {
        expectNumber(element.target, `${where}.target`);
      }
      expectArray(element.series, `${where}.series`, LIMITS.chartSeries);
      expect(element.series.length > 0, `${where}.series`, 'expected at least one series');
      element.series.forEach((series, index) => {
        expectString(series.name, `${where}.series[${index}].name`);
        expectArray(series.points, `${where}.series[${index}].points`, LIMITS.chartPoints);
        series.points.forEach((point, pointIndex) => {
          expectNumber(point, `${where}.series[${index}].points[${pointIndex}]`);
        });
      });
      return;
    }
    case 'notice': {
      expect(TONES.has(element.tone), `${where}.tone`, `unknown tone ${JSON.stringify(element.tone)}`);
      expectString(element.text, `${where}.text`, LIMITS.textChars);
      if (element.until !== undefined) {
        expectNumber(element.until, `${where}.until`);
      }
      return;
    }
    case 'table': {
      expectArray(element.columns, `${where}.columns`, LIMITS.tableColumns);
      expect(element.columns.length > 0, `${where}.columns`, 'expected at least one column');
      element.columns.forEach((column, index) => expectString(column, `${where}.columns[${index}]`));
      expectArray(element.rows, `${where}.rows`, LIMITS.tableRows);
      element.rows.forEach((row, rowIndex) => {
        expectArray(row, `${where}.rows[${rowIndex}]`);
        row.forEach((cell, cellIndex) => {
          const whereCell = `${where}.rows[${rowIndex}][${cellIndex}]`;
          if (isObject(cell)) {
            expectString(cell.text, `${whereCell}.text`);
            if (cell.state !== undefined) {
              expectState(cell.state, `${whereCell}.state`);
            }
          } else {
            expectString(cell, whereCell);
          }
        });
      });
      return;
    }
    case 'properties': {
      expectArray(element.items, `${where}.items`, LIMITS.propertyItems);
      expect(element.items.length > 0, `${where}.items`, 'expected at least one property');
      element.items.forEach((item, index) => {
        expectString(item.key, `${where}.items[${index}].key`);
        expectString(item.value, `${where}.items[${index}].value`);
        if (item.copy !== undefined) {
          expect(typeof item.copy === 'boolean', `${where}.items[${index}].copy`, 'expected a boolean');
        }
      });
      return;
    }
    case 'code': {
      expectString(element.text, `${where}.text`);
      expect(element.text.split('\n').length <= LIMITS.codeLines, `${where}.text`,
        `expected at most ${LIMITS.codeLines} lines`);
      expectOptionalString(element.path, `${where}.path`);
      expectOptionalString(element.language, `${where}.language`);
      if (element.diff !== undefined) {
        expect(typeof element.diff === 'boolean', `${where}.diff`, 'expected a boolean');
      }
      if (element.additions !== undefined) {
        expectNumber(element.additions, `${where}.additions`);
      }
      if (element.deletions !== undefined) {
        expectNumber(element.deletions, `${where}.deletions`);
      }
      return;
    }
    case 'files': {
      expectArray(element.items, `${where}.items`, LIMITS.fileItems);
      expect(element.items.length > 0, `${where}.items`, 'expected at least one file');
      element.items.forEach((item, index) => {
        expectString(item.path, `${where}.items[${index}].path`);
        expect(item.path.length > 0, `${where}.items[${index}].path`, 'expected a non-empty path');
        if (item.size !== undefined) {
          expectNumber(item.size, `${where}.items[${index}].size`);
        }
      });
      return;
    }
    case 'row': {
      expectArray(element.items, `${where}.items`);
      expect(element.items.length === 2, `${where}.items`, `expected exactly two items, got ${element.items.length}`);
      element.items.forEach((item, index) => validateRowElement(item, `${where}.items[${index}]`));
      return;
    }
    default:
      fail(`${where}.type`, `unknown element type ${JSON.stringify(element.type)}`);
  }
}

function validateMessage(message, where) {
  expect(isObject(message), where, 'expected a JSON object');
  expect(typeof message.op === 'string', `${where}.op`, 'expected an op');
  switch (message.op) {
    case 'set': {
      expectString(message.id, `${where}.id`);
      expect(message.id.length > 0, `${where}.id`, 'expected a non-empty id');
      validateElement(message.element, `${where}.element`);
      return;
    }
    case 'remove': {
      expectString(message.id, `${where}.id`);
      return;
    }
    case 'log': {
      expect(typeof message.hidden === 'boolean', `${where}.hidden`, 'expected a boolean');
      return;
    }
    case 'result': {
      expect(typeof message.ok === 'boolean', `${where}.ok`, 'expected a boolean');
      expectString(message.summary, `${where}.summary`);
      expect(message.summary.trim().length > 0, `${where}.summary`, 'expected a non-empty summary');
      if (message.outputs !== undefined) {
        expect(isObject(message.outputs), `${where}.outputs`, 'expected an object');
      }
      return;
    }
    default:
      fail(`${where}.op`, `unknown op ${JSON.stringify(message.op)}`);
  }
}

function parseOutput(stdout, label) {
  const messages = [];
  const errors = [];
  const lines = stdout.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (!line.startsWith(LINE_PREFIX)) {
      return;
    }
    const json = line.slice(LINE_PREFIX.length);
    let message;
    try {
      message = JSON.parse(json);
    } catch (error) {
      errors.push(`line ${index + 1}: bad JSON (${error.message}): ${json.slice(0, 120)}`);
      return;
    }
    try {
      validateMessage(message, `${label} line ${index + 1}`);
    } catch (error) {
      errors.push(error.message);
    }
    messages.push(message);
  });
  assert.deepEqual(errors, [], `${label} sent invalid protocol lines:\n${errors.join('\n')}`);
  return messages;
}

function probe(command, args) {
  if (command && command.includes('/') && !existsSync(command)) {
    return { ok: false, detail: 'not found' };
  }
  try {
    const result = spawnSync(command, args, { encoding: 'utf8', timeout: 20000, windowsHide: true });
    if (result.error) {
      return { ok: false, detail: result.error.message };
    }
    if (result.status !== 0) {
      return { ok: false, detail: (result.stderr || result.stdout || '').trim() || `exit ${result.status}` };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, detail: error.message };
  }
}

function findBash() {
  const candidates = [
    process.env.UNIFY_TEST_BASH,
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    'bash',
  ].filter(Boolean);
  const attempts = [];
  for (const candidate of candidates) {
    const result = probe(candidate, ['--version']);
    if (result.ok) {
      return { ok: true, command: candidate };
    }
    attempts.push(`${candidate}: ${result.detail}`);
  }
  return { ok: false, detail: attempts.join('; ') };
}

function findPython() {
  const candidates = [
    { command: 'python', prefix: ['-u'] },
    { command: 'python3', prefix: ['-u'] },
    { command: 'py', prefix: ['-3', '-u'] },
  ];
  const attempts = [];
  for (const candidate of candidates) {
    const result = probe(candidate.command, ['--version']);
    if (result.ok) {
      return { ok: true, command: candidate.command, prefix: candidate.prefix };
    }
    attempts.push(`${candidate.command}: ${result.detail}`);
  }
  return { ok: false, detail: attempts.join('; ') };
}

function findPowerShell() {
  const candidates = ['powershell', 'pwsh'];
  const attempts = [];
  for (const candidate of candidates) {
    const result = probe(candidate, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()']);
    if (result.ok) {
      return { ok: true, command: candidate };
    }
    attempts.push(`${candidate}: ${result.detail}`);
  }
  return { ok: false, detail: attempts.join('; ') };
}

function findLune() {
  const result = probe('lune', ['--version']);
  return result.ok ? { ok: true, command: 'lune' } : { ok: false, detail: result.detail };
}

function prependPath(value, folder) {
  if (!value) {
    return folder;
  }
  return folder + delimiter + value;
}

const runtimeFound = {
  node: { ok: true, command: process.execPath, prefix: [] },
  python: findPython(),
  bash: findBash(),
  powershell: findPowerShell(),
  luau: findLune(),
};

const runtimes = [
  { id: 'node', folder: 'node-demo', entry: 'main.js', script: 'main.js' },
  { id: 'python', folder: 'python-demo', entry: 'main.py', script: 'main.py' },
  { id: 'bash', folder: 'bash-demo', entry: 'main.sh', script: 'main.sh' },
  { id: 'powershell', folder: 'powershell-demo', entry: 'main.ps1', script: 'main.ps1' },
  { id: 'luau', folder: 'luau-demo', entry: 'main.luau', script: 'main.luau' },
];

function skipReason(runtime) {
  const found = runtimeFound[runtime];
  if (found.ok) {
    return undefined;
  }
  return `${runtime} is not available on this machine (${found.detail})`;
}

function runtimeCommand(runtime, entryPath) {
  const found = runtimeFound[runtime];
  switch (runtime) {
    case 'node':
      return { command: found.command, args: [entryPath] };
    case 'python':
      return { command: found.command, args: [...found.prefix, entryPath] };
    case 'bash':
      return { command: found.command, args: [entryPath] };
    case 'powershell':
      return { command: found.command, args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', entryPath] };
    case 'luau':
      return { command: found.command, args: ['run', entryPath] };
    default:
      throw new Error(`Unknown runtime ${runtime}`);
  }
}

function buildEnvironment(runtime) {
  const projectDir = mkdtempSync(join(tmpdir(), `unify-wf-${runtime}-project-`));
  const runDir = mkdtempSync(join(tmpdir(), `unify-wf-${runtime}-run-`));
  const folder = join(fixturesDir, runtimes.find(item => item.id === runtime).folder);
  const inputs = { title: `Test ${runtime}`, frames: 2 };
  const env = {
    ...process.env,
    UNIFY_WORKFLOW_INPUTS: JSON.stringify(inputs),
    UNIFY_WORKFLOW_RUN_DIR: runDir,
    UNIFY_WORKFLOW_DIR: folder,
    UNIFY_PROJECT_DIR: projectDir,
    UNIFY_WORKFLOW_HELPERS: helpersDir,
    PYTHONPATH: prependPath(process.env.PYTHONPATH, helpersDir),
    NODE_PATH: prependPath(process.env.NODE_PATH, helpersDir),
    LUA_PATH: [join(helpersDir, '?.luau'), join(helpersDir, '?', 'init.luau'), process.env.LUA_PATH || '']
      .filter(Boolean)
      .join(';'),
    PYTHONUNBUFFERED: '1',
  };
  return { projectDir, runDir, folder, inputs, env };
}

function runScript(runtime, entryPath, projectDir, env) {
  const { command, args } = runtimeCommand(runtime, entryPath);
  const result = spawnSync(command, args, {
    cwd: projectDir,
    env,
    encoding: 'utf8',
    timeout: 120000,
    windowsHide: true,
  });
  if (result.error) {
    throw result.error;
  }
  const stderr = (result.stderr || '').trim();
  assert.equal(result.status, 0, `${runtime} exited with ${result.status}${stderr ? `\n${stderr}` : ''}`);
  return result.stdout;
}

for (const runtime of runtimes) {
  test(`${runtime.id}: demo workflow sends valid elements`, { skip: skipReason(runtime.id) }, () => {
    const { projectDir, runDir, folder, inputs, env } = buildEnvironment(runtime.id);
    try {
      const entryPath = join(folder, runtime.entry);
      const messages = parseOutput(runScript(runtime.id, entryPath, projectDir, env), runtime.id);
      const ids = new Set(messages.filter(message => message.op === 'set').map(message => message.id));

      const expectedIds = [
        'text', 'steps', 'progress', 'stages', 'items', 'chart', 'preview', 'gallery',
        'candidates', 'compare', 'stats', 'notice', 'table', 'properties', 'code', 'files', 'row',
      ];
      for (const id of expectedIds) {
        assert.ok(ids.has(id), `${runtime.id} did not set element "${id}"`);
      }
      // A set immediately followed by a remove may coalesce away; the remove must survive.
      assert.ok(messages.some(message => message.op === 'remove' && message.id === 'scratch'),
        `${runtime.id} did not remove the scratch element`);

      const results = messages.filter(message => message.op === 'result');
      assert.equal(results.length, 1, `${runtime.id} should send exactly one result`);
      assert.equal(results[0].ok, true);
      assert.match(results[0].summary, new RegExp(`Test ${runtime.id}`), 'summary should use the title input');

      const gallery = messages.filter(message => message.op === 'set' && message.id === 'gallery').at(-1);
      assert.equal(gallery.element.items.length, inputs.frames, 'gallery should follow the frames input');
      assert.ok(existsSync(join(runDir, 'after.png')), 'demo should write after.png');
      assert.ok(existsSync(join(runDir, `frame-${inputs.frames}.png`)), 'demo should write its last frame');
    } finally {
      rmSync(projectDir, { recursive: true, force: true });
      rmSync(runDir, { recursive: true, force: true });
    }
  });

  test(`${runtime.id}: repeated progress updates coalesce`, { skip: skipReason(runtime.id) }, () => {
    const { projectDir, runDir, env } = buildEnvironment(runtime.id);
    try {
      const scriptPath = join(projectDir, runtime.script);
      writeFileSync(scriptPath, coalescingScript(runtime.id));
      const messages = parseOutput(runScript(runtime.id, scriptPath, projectDir, env), `${runtime.id} coalescing`);
      const sets = messages.filter(message => message.op === 'set' && message.id === 'fast');
      assert.ok(sets.length >= 1, 'expected at least one progress update');
      assert.ok(sets.length < 200, `expected far fewer than 1000 lines, got ${sets.length}`);
      assert.equal(sets.at(-1).element.value, 1000, 'the last update should carry the final value');
      const results = messages.filter(message => message.op === 'result');
      assert.equal(results.length, 1);
      assert.equal(results[0].ok, true);
    } finally {
      rmSync(projectDir, { recursive: true, force: true });
      rmSync(runDir, { recursive: true, force: true });
    }
  });
}

function coalescingScript(runtime) {
  switch (runtime) {
    case 'node':
      return `'use strict';
const wf = require('unify-workflow');
const bar = new wf.Progress('fast', 'Fast', 1000);
for (let index = 1; index <= 1000; index += 1) {
  bar.update(index);
}
wf.result(true, 'coalesced');
`;
    case 'python':
      return `import unify_workflow as wf

bar = wf.Progress("fast", "Fast", 1000)
for index in range(1, 1001):
    bar.update(index)
wf.result(True, "coalesced")
`;
    case 'bash':
      return `#!/usr/bin/env bash
set -euo pipefail
source "$UNIFY_WORKFLOW_HELPERS/unify-workflow.sh"

for index in $(seq 1 1000); do
    progress fast "Fast" "$index" 1000
done
result true "coalesced"
`;
    case 'powershell':
      return `Import-Module (Join-Path $env:UNIFY_WORKFLOW_HELPERS 'UnifyWorkflow.psm1') -Force

$bar = UnifyWorkflow\\Progress -Id 'fast' -Label 'Fast' -Max 1000
for ($index = 1; $index -le 1000; $index += 1) {
    $bar.update($index)
}
UnifyWorkflow\\result -Ok $true -Summary 'coalesced'
`;
    case 'luau':
      return `local process = require("@lune/process")
local wf = require(process.env.UNIFY_WORKFLOW_HELPERS .. "/unify_workflow")

local bar = wf.Progress("fast", "Fast", 1000)
for index = 1, 1000 do
    bar.update(index)
end
wf.result(true, "coalesced")
`;
    default:
      throw new Error(`Unknown runtime ${runtime}`);
  }
}
