import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as io from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { globalMemoryFolder } from '../runtime/memory';
import { unifyHome } from '../unify/settings';
import type { WorkflowInput, WorkflowManifest, WorkflowRunRecord, WorkflowRuntime, WorkflowScope, WorkflowSummary } from './types';

const runtimes: WorkflowRuntime[] = ['python', 'node', 'bash', 'powershell', 'luau'];
const skipped = new Set(['node_modules', '__pycache__', '.git']);
const inside = (root: string, target: string): boolean => {
  const rel = relative(resolve(root), resolve(target));
  return !!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};
const posix = (value: string): string => value.split(sep).join('/');
const eligible = (name: string): boolean => !name.startsWith('.') && !skipped.has(name);

/** Workflow roots, including roots not yet created. */
export function workflowRoots(projectRoot?: string): { scope: WorkflowScope; path: string }[] {
  return [
    { scope: 'global', path: join(globalMemoryFolder(unifyHome()), 'workflows') },
    ...(projectRoot ? [{ scope: 'project' as const, path: join(projectRoot, '.unify', 'memory', 'workflows') }] : []),
  ];
}

function summarize(folder: string, scope: WorkflowScope, root: string): WorkflowSummary {
  const rel = posix(relative(root, folder));
  const item: WorkflowSummary = { id: `${scope}:${rel}`, scope, topic: rel.split('/').slice(0, -1), path: folder, files: [] };
  const manifestFile = join(folder, 'workflow.json');
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('manifest must be an object');
    const manifest = parsed as WorkflowManifest;
    if (typeof manifest.name !== 'string' || !manifest.name.trim()) throw new Error('name is missing');
    if (!runtimes.includes(manifest.runtime)) throw new Error('runtime is invalid');
    if (typeof manifest.entry !== 'string' || !manifest.entry || isAbsolute(manifest.entry) || !inside(folder, resolve(folder, manifest.entry)) || !fs.existsSync(resolve(folder, manifest.entry)) || !fs.statSync(resolve(folder, manifest.entry)).isFile()) {
      throw new Error('entry does not exist inside the workflow folder');
    }
    item.manifest = manifest;
  } catch (error) {
    item.error = `Invalid workflow.json: ${error instanceof Error ? error.message : String(error)}`;
  }
  let newest = 0;
  const walk = (directory: string): void => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (eligible(entry.name)) walk(full);
      } else if (entry.isFile()) {
        const stat = fs.statSync(full);
        newest = Math.max(newest, stat.mtimeMs);
        if (item.files.length < 200) item.files.push(posix(relative(folder, full)));
      }
    }
  };
  try {
    const stat = fs.statSync(folder);
    item.createdAt = stat.birthtimeMs;
    walk(folder);
    item.updatedAt = Math.max(stat.mtimeMs, newest);
    item.files.sort();
  } catch { /* A folder removed during listing stays represented. */ }
  return item;
}

/** Find workflow folders under topic folders. */
export function listWorkflows(projectRoot?: string): WorkflowSummary[] {
  const items: WorkflowSummary[] = [];
  for (const { scope, path: root } of workflowRoots(projectRoot)) {
    const walk = (folder: string): void => {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { return; }
      if (folder !== root && entries.some(entry => entry.isFile() && entry.name === 'workflow.json')) {
        items.push(summarize(folder, scope, root));
        return;
      }
      for (const entry of entries) {
        if (entry.isDirectory() && eligible(entry.name) && !entry.isSymbolicLink()) walk(join(folder, entry.name));
      }
    };
    walk(root);
  }
  return items;
}

/** Resolve a workflow id (`global:roblox/analytics`), its plain name (the project's own first), a folder, a relative project path, or a manifest path. */
export function resolveWorkflow(pathOrId: string, projectRoot?: string): WorkflowSummary | undefined {
  if (!pathOrId) return undefined;
  const items = listWorkflows(projectRoot);
  const byId = items.find(item => item.id === pathOrId);
  if (byId) return byId;
  const folder = resolve(isAbsolute(pathOrId) ? pathOrId : join(projectRoot ?? process.cwd(), pathOrId));
  const target = basename(folder) === 'workflow.json' ? dirname(folder) : folder;
  return items.find(item => resolve(item.path) === target)
    ?? items.find(item => item.id === `project:${pathOrId}`)
    ?? items.find(item => item.id === `global:${pathOrId}`);
}

/** Validate and normalize all supplied inputs, reporting errors together. */
export function validateInputs(manifest: WorkflowManifest, inputs: Record<string, unknown>): { values: Record<string, unknown> } | { error: string } {
  const definitions = manifest.inputs ?? {};
  const supplied = inputs ?? {};
  const values: Record<string, unknown> = {};
  const errors: string[] = [];
  for (const name of Object.keys(supplied)) if (!(name in definitions)) errors.push(`Unknown input "${name}"`);
  for (const [name, definition] of Object.entries(definitions)) {
    const input = definition as WorkflowInput;
    let value = supplied[name] === undefined ? input.default : supplied[name];
    if (value === undefined || value === null || value === '') {
      if (input.required && input.default === undefined) errors.push(`Missing required input "${name}"`);
      continue;
    }
    if (input.type === 'number' || input.type === 'integer') {
      if (typeof value === 'string' && value.trim()) value = Number(value);
      if (typeof value !== 'number' || !Number.isFinite(value) || (input.type === 'integer' && !Number.isInteger(value))) errors.push(`Input "${name}" must be a ${input.type}`);
    } else if (input.type === 'boolean') {
      if (typeof value === 'string') {
        if (value.toLowerCase() === 'true') value = true;
        else if (value.toLowerCase() === 'false') value = false;
      }
      if (typeof value !== 'boolean') errors.push(`Input "${name}" must be a boolean`);
    } else if (typeof value !== 'string') errors.push(`Input "${name}" must be a string`);
    if (input.type === 'enum' && !input.options?.includes(value as string)) errors.push(`Input "${name}" must be one of: ${(input.options ?? []).join(', ')}`);
    values[name] = value;
  }
  return errors.length ? { error: errors.join('; ') } : { values };
}

/**
 * Hash every file the script could load, excluding only the top-level README and .git.
 * Dependency folders (node_modules, __pycache__) are hashed too: code there runs implicitly, so an
 * agent must not be able to change it under a trusted hash. Symlinks hash their target path and,
 * for files, their content. A folder too large to hash fully gets a one-off hash that is never trusted.
 */
export async function workflowHash(folder: string): Promise<string> {
  const files: string[] = [];
  const links: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await io.readdir(directory, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = join(directory, entry.name);
      if (entry.isSymbolicLink()) links.push(full);
      else if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && !(directory === folder && entry.name === 'README.md')) files.push(full);
    }
  };
  await walk(folder);
  const byPath = (a: string, b: string): number => posix(relative(folder, a)).localeCompare(posix(relative(folder, b)));
  files.sort(byPath);
  links.sort(byPath);
  const hash = createHash('sha256');
  let count = 0;
  let bytes = 0;
  // Prefetch at most eight files while updating the digest strictly in path order.
  const pending = new Map<number, Promise<{ size: number; content: Buffer }>>();
  const load = (index: number): void => {
    pending.set(index, (async () => ({ size: (await io.stat(files[index])).size, content: await io.readFile(files[index]) }))());
  };
  for (let index = 0; index < Math.min(8, files.length); index++) load(index);
  for (const file of files) {
    const { size, content } = await pending.get(count)!;
    pending.delete(count);
    if (count + 8 < files.length) load(count + 8);
    if (count >= 5000 || bytes + size > 200 * 1024 * 1024) {
      await Promise.allSettled(pending.values());
      return `untrusted-${randomUUID()}`;
    }
    hash.update(posix(relative(folder, file))).update('\0').update(content);
    count++;
    bytes += content.length;
  }
  for (const link of links) {
    hash.update('\0LINK').update(posix(relative(folder, link))).update('\0').update(await io.readlink(link));
    try { if ((await io.stat(link)).isFile()) hash.update(await io.readFile(link)); } catch { hash.update('\0BROKEN'); }
  }
  return hash.digest('hex');
}

const trustFile = (): string => join(unifyHome(), 'workflow-trust.json');
function trusted(): Promise<{ trusted: { hash: string; path: string; trustedAt: number }[] }> {
  return io.readFile(trustFile(), 'utf8').then(text => {
    const data = JSON.parse(text);
    return { trusted: Array.isArray(data.trusted) ? data.trusted : [] };
  }).catch(() => ({ trusted: [] }));
}
/** Whether a hash was explicitly approved. */
export async function isTrusted(hash: string): Promise<boolean> { return (await trusted()).trusted.some(item => item.hash === hash); }
let trustWrite: Promise<void> = Promise.resolve();
/** Atomically persist trust for a workflow hash. Serialize concurrent approvals to avoid losing updates. */
export function trustWorkflow(hash: string, folder: string): Promise<void> {
  const write = trustWrite.then(async () => {
    const data = await trusted();
    if (data.trusted.some(item => item.hash === hash)) return;
    data.trusted.push({ hash, path: folder, trustedAt: Date.now() });
    await io.mkdir(unifyHome(), { recursive: true });
    const temporary = `${trustFile()}.${randomUUID()}.tmp`;
    await io.writeFile(temporary, JSON.stringify(data, null, 2));
    await io.rename(temporary, trustFile());
  });
  trustWrite = write.catch(() => {});
  return write;
}
/** Create the output folder for a run. */
export async function newRunDir(runId: string): Promise<string> {
  if (!/^[a-zA-Z0-9_-]+$/.test(runId)) throw new Error('Invalid run id.');
  const directory = join(unifyHome(), 'workflow-runs', runId);
  await io.mkdir(directory, { recursive: true });
  return directory;
}
const historyFile = (): string => join(unifyHome(), 'workflow-runs', 'history.jsonl');
/** Append one run status snapshot. */
export async function appendRunRecord(record: WorkflowRunRecord): Promise<void> {
  await io.mkdir(dirname(historyFile()), { recursive: true });
  await io.appendFile(historyFile(), `${JSON.stringify(record)}\n`);
}
/** Read the latest status for each run, newest first. */
export async function listRunRecords(workflowId?: string, limit = 100): Promise<WorkflowRunRecord[]> {
  let lines: string[];
  try { lines = (await io.readFile(historyFile(), 'utf8')).split(/\r?\n/); } catch { return []; }
  const seen = new Set<string>();
  const result: WorkflowRunRecord[] = [];
  for (let index = lines.length - 1; index >= 0 && result.length < limit; index--) {
    try {
      const record = JSON.parse(lines[index]) as WorkflowRunRecord;
      if (typeof record.runId !== 'string' || !record.runId || typeof record.workflowId !== 'string' || seen.has(record.runId)) continue;
      seen.add(record.runId);
      if (!workflowId || record.workflowId === workflowId) result.push(record);
    } catch { /* Ignore partial or malformed lines. */ }
  }
  return result;
}

/** Create a workflow and a runnable helper-based entry stub. */
export function createWorkflow(scope: WorkflowScope, topic: string[], name: string, runtime: WorkflowRuntime, projectRoot?: string): WorkflowSummary {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) throw new Error('Workflow name must be kebab-case.');
  if (!runtimes.includes(runtime)) throw new Error('Invalid workflow runtime.');
  if (!Array.isArray(topic) || topic.some(part => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(part))) throw new Error('Topic folders must be kebab-case.');
  const root = workflowRoots(projectRoot).find(item => item.scope === scope);
  if (!root) throw new Error('Open a project to create a project workflow.');
  const folder = join(root.path, ...topic, name);
  if (fs.existsSync(folder)) throw new Error(`Workflow "${name}" already exists.`);
  fs.mkdirSync(folder, { recursive: true });
  const entries: Record<WorkflowRuntime, [string, string]> = {
    python: ['main.py', 'import unify_workflow as wf\n\nwf.result(True, "Done")\n'],
    node: ['main.js', 'const wf = require("unify-workflow");\n\nwf.result(true, "Done");\n'],
    bash: ['main.sh', '#!/usr/bin/env bash\nsource "$UNIFY_WORKFLOW_HELPERS/unify-workflow.sh"\n\nresult true "Done"\n'],
    powershell: ['main.ps1', 'Import-Module "$env:UNIFY_WORKFLOW_HELPERS/UnifyWorkflow.psm1"\n\nresult $true "Done"\n'],
    luau: ['main.luau', 'local wf = require("unify_workflow")\n\nwf.result(true, "Done")\n'],
  };
  const [entry, stub] = entries[runtime];
  const manifest: WorkflowManifest = { name, description: '', runtime, entry, inputs: {}, steps: [] };
  fs.writeFileSync(join(folder, 'workflow.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(join(folder, entry), stub);
  fs.writeFileSync(join(folder, 'README.md'), `# ${name}\n\nDescribe this workflow here.\n`);
  return summarize(folder, scope, root.path);
}
