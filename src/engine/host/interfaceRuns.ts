/** Start page source workflows through the same runner, trust store and history as user-started workflows. */
import { randomUUID } from 'node:crypto';
import type { Host } from '../extension';
import type { WorkflowSource, PageSourceState, FilterValues, InterfacePage } from '../unify/interfacePage';
import { MAX_SOURCE_BYTES, fillInputs, inputFilters, usedFilterValues } from '../unify/interfacePage';
import { appendRunRecord, isTrusted, newRunDir, resolveWorkflow, trustWorkflow, validateInputs, workflowHash } from '../workflows/store';
import { startWorkflow, workflowCommand, type WorkflowProcess } from '../workflows/runner';
import type { WorkflowRun } from '../workflows/types';
import * as vscode from 'vscode';
import { saveSource } from './interfaceDataStore';

export interface ActiveSource {
  signature: string;
  cancel: () => void;
  process?: WorkflowProcess;
}

export const activeSources = new Map<string, ActiveSource>();
export const sourceKey = (project: string, id: string, sourceId: string): string => `${project}\n${id}\n${sourceId}`;
export const cancelSource = (key: string): void => {
  const active = activeSources.get(key);
  if (active) {
    activeSources.delete(key);
    active.cancel();
  }
};

export function disposeSourceRuns(): void {
  for (const key of activeSources.keys()) cancelSource(key);
}

export interface PageSourceRun {
  host: Host;
  project: string;
  interfaceId: string;
  page: InterfacePage;
  source: WorkflowSource;
  filters: FilterValues;
  /** Hash of the workflow the user just allowed. It counts only when the files on disk still have it. */
  approve?: string;
  publish: (state: PageSourceState) => void;
}

/** Runs one source, or joins the same run that is already going. Every outcome, errors too, arrives through `publish`. */
export async function runPageSource({ host, project, interfaceId, page, source, filters, approve, publish }: PageSourceRun): Promise<void> {
  const key = sourceKey(project, interfaceId, source.id);
  let slot: ActiveSource | undefined;
  try {
    const unknown = inputFilters(source.inputs).filter(name => !page.filters.some(filter => filter.id === name));
    if (unknown.length) throw new Error(`Unknown filter: ${unknown.join(', ')}`);
    const inputs = fillInputs(source.inputs, page.filters, filters);
    const signature = JSON.stringify([source.workflow, inputs]);
    if (activeSources.get(key)?.signature === signature) {
      publish({ sourceId: source.id, state: 'running' });
      return;
    }
    cancelSource(key);
    slot = { signature, cancel: () => undefined };
    activeSources.set(key, slot);
    const workflow = resolveWorkflow(source.workflow, project);
    if (!workflow?.manifest) throw new Error(workflow?.error || `Workflow not found: ${source.workflow}`);
    const validation = validateInputs(workflow.manifest, inputs);
    if ('error' in validation) throw new Error(validation.error);
    const hash = await workflowHash(workflow.path);
    if (activeSources.get(key) !== slot) return;
    if (approve === hash) await trustWorkflow(hash, workflow.path);
    if (!await isTrusted(hash)) {
      if (activeSources.get(key) !== slot) return;
      activeSources.delete(key);
      publish({ sourceId: source.id, state: 'approval', approval: {
        name: workflow.manifest.name, command: workflowCommand(workflow.manifest, workflow.path), path: workflow.path, hash,
      } });
      return;
    }
    // Hash again immediately before launch: an edit between approval and spawn must not execute under stale trust.
    if (await workflowHash(workflow.path) !== hash) throw new Error('Workflow files changed; refresh to review them again.');
    if (activeSources.get(key) !== slot) return;
    const runId = randomUUID();
    const runDir = await newRunDir(runId);
    if (activeSources.get(key) !== slot) return;
    const run: WorkflowRun = {
      runId, name: workflow.manifest.name, path: workflow.path, scope: workflow.scope,
      state: 'running', startedAt: Date.now(), startedBy: 'You', elements: [], log: [], logTotal: 0, runDir,
    };
    const record = { runId, workflowId: workflow.id, startedAt: run.startedAt, startedBy: 'You' };
    await appendRunRecord({ ...record, state: 'running' });
    if (activeSources.get(key) !== slot) return;
    const account = host.oauthAccounts?.getDefault('claude-cli');
    const process = startWorkflow({
      run, manifest: workflow.manifest, inputs: validation.values, cwd: project,
      extensionPath: host.context.extensionPath,
      nodePath: vscode.workspace.getConfiguration('unify').get<string>('runtime.nodePath') || undefined,
      env: account ? { CLAUDE_CONFIG_DIR: account.directory } : undefined,
      onSnapshot: snapshot => {
        if (activeSources.get(key) === slot) publish({ sourceId: source.id, state: 'running', progress: snapshot.summary });
      },
      resolveMedia: () => undefined,
    });
    slot.process = process;
    slot.cancel = () => process.cancel();
    publish({ sourceId: source.id, state: 'running' });
    const finished = await process.finished;
    await appendRunRecord({ ...record, state: finished.state, endedAt: finished.endedAt, summary: finished.summary });
    if (activeSources.get(key) !== slot) return;
    if (finished.state !== 'done') {
      activeSources.delete(key);
      publish({ sourceId: source.id, state: finished.state === 'cancelled' ? 'idle' : 'error',
        ...(finished.state === 'cancelled' ? {} : { error: finished.summary || finished.log.at(-1)?.text || 'Workflow failed.' }) });
      return;
    }
    const data = process.outputs ?? {};
    if (Buffer.byteLength(JSON.stringify(data)) > MAX_SOURCE_BYTES) throw new Error('Workflow result is too large (limit 2 MB).');
    const saved = {
      workflow: source.workflow,
      data,
      fetchedAt: Date.now(),
      filters: usedFilterValues(source, filters),
    };
    if (activeSources.get(key) !== slot) return;
    await saveSource(host, project, interfaceId, source.id, saved, () => activeSources.get(key) === slot);
    if (activeSources.get(key) !== slot) return;
    activeSources.delete(key);
    publish({ sourceId: source.id, state: 'idle', data, fetchedAt: saved.fetchedAt, filters: saved.filters });
  } catch (error) {
    if (slot && activeSources.get(key) !== slot) return;
    if (slot) activeSources.delete(key);
    publish({ sourceId: source.id, state: 'error', error: error instanceof Error ? error.message : String(error) });
  }
}
