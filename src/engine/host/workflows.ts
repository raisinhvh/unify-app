/** Workflow tool execution, permission gating, card delivery and run lifecycle. */
import type { Host as ExtensionHost } from '../extension';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DelegateResult } from '../delegate/host';
import type { Actor, Chat } from './types';
import { WAIT_WORKFLOWS } from '../workflows/types';
import { WAIT_GAVE_WAY } from '../runtime/toolQueue';
import type { RunWorkflowArgs, WorkflowRun } from '../workflows/types';
import { appendRunRecord, isTrusted, newRunDir, resolveWorkflow, trustWorkflow, validateInputs, workflowHash } from '../workflows/store';
import { startWorkflow, workflowCommand, WorkflowProcess } from '../workflows/runner';
import { queueUserMessage } from '../delegate/messaging';

const activeRuns = new Map<string, { process: WorkflowProcess; chatId: string; background: boolean; inputs: Record<string, unknown>; workflowId: string }>();
const previousRuns = new Map<string, { run: WorkflowRun; inputs: Record<string, unknown>; hash: string }>();

/** Background runs an agent can collect with wait_for_workflows. Finished runs stay so a late wait still gets the result. */
interface BackgroundRun {
  runId: string;
  name: string;
  owner: string;
  finished: Promise<DelegateResult>;
  result?: DelegateResult;
  /** Agents currently inside wait_for_workflows for this run; while any wait, the inbox copy of the result is skipped. */
  waiters: number;
}
const backgroundRuns = new Map<string, BackgroundRun>();
const KEPT_BACKGROUND_RUNS = 100;

function rememberBackgroundRun(run: BackgroundRun): void {
  backgroundRuns.set(run.runId, run);
  for (const [runId, entry] of backgroundRuns) {
    if (backgroundRuns.size <= KEPT_BACKGROUND_RUNS) break;
    if (entry.result) backgroundRuns.delete(runId);
  }
}

function outcome(run: WorkflowRun, outputs?: Record<string, unknown>): DelegateResult {
  const detail = [`${run.summary || run.state}`, `Run folder: ${run.runDir}`];
  if (outputs) detail.push(`Outputs: ${JSON.stringify(outputs)}`);
  if (run.state === 'failed') detail.push(`Last log lines:\n${run.log.slice(-20).map(item => item.text).join('\n')}`);
  return { text: detail.join('\n'), isError: run.state !== 'done' };
}

/** Starts a workflow, returning a tool result when foreground or its run id immediately when background. */
/**
 * userAction marks a user click (card Re-run). It skips approval only while the files still hash to
 * approvedHash, the hash of the run being repeated; an agent edit in between asks again.
 */
export async function runWorkflow(this: ExtensionHost, chat: Chat, actor: Actor, args: RunWorkflowArgs, userAction = false, approvedHash?: string): Promise<DelegateResult> {
  if (actor.readOnly || this.jobReadOnly(chat) && !userAction) return { text: 'This agent is read-only and may not run workflows.', isError: true };
  if (typeof args.path !== 'string' || !args.path.trim()) return { text: 'A workflow path is required.', isError: true };
  const project = chat.record.noFolder ? undefined : chat.record.project?.path || chat.mirror.cwd;
  const workflow = resolveWorkflow(args.path, project);
  if (!workflow?.manifest) return { text: workflow?.error || `Workflow not found: ${args.path}`, isError: true };
  const validation = validateInputs(workflow.manifest, args.inputs || {});
  if ('error' in validation) return { text: validation.error, isError: true };
  const hash = await workflowHash(workflow.path);
  const userApproved = userAction && approvedHash === hash;
  if (!userApproved && !await isTrusted(hash)) {
    const command = workflowCommand(workflow.manifest, workflow.path);
    const verdict = await this.decideApproval(chat, actor, `Run workflow ${workflow.manifest.name}: ${command}`, {
      tool: 'Bash', input: { command }, workflowApproval: { name: workflow.manifest.name, onAlways: () => trustWorkflow(hash, workflow.path) },
    });
    if (verdict !== true) return { text: typeof verdict === 'string' ? verdict : 'Workflow run was not approved.', isError: true };
    if (await workflowHash(workflow.path) !== hash) return { text: 'The workflow files changed while waiting for approval. Run it again to review the new version.', isError: true };
  }
  const runId = randomUUID();
  const child = !userAction && actor.owner !== chat.ownerId ? [...this.childRuns].find(item => item.owner === actor.owner) : undefined;
  const runDir = await newRunDir(runId);
  const run: WorkflowRun = { runId, name: workflow.manifest.name, path: workflow.path, scope: workflow.scope, state: 'running', startedAt: Date.now(), startedBy: userAction ? 'You' : actor.label, elements: [], log: [], logTotal: 0, runDir };
  const record = { runId, workflowId: workflow.id, chatId: chat.record.id, startedAt: run.startedAt, startedBy: run.startedBy };
  await appendRunRecord({ ...record, state: 'running' });
  // Point Claude tooling inside the workflow (transcript reports, CLI calls) at the chat's own Claude account directory.
  const ownAccount = this.oauthAccounts.get(chat.record.accountId);
  const claudeAccount = ownAccount?.provider === 'claude-cli' ? ownAccount : this.oauthAccounts.getDefault('claude-cli');
  const process = startWorkflow({ run, manifest: workflow.manifest, inputs: validation.values, cwd: project || runDir, extensionPath: this.context.extensionPath,
    env: claudeAccount ? { CLAUDE_CONFIG_DIR: claudeAccount.directory } : undefined,
    nodePath: (await import('vscode')).workspace.getConfiguration('unify').get<string>('runtime.nodePath') || undefined,
    onSnapshot: snapshot => this.sidebar.postMessage(child
      ? { type: 'subagentEvent', sessionId: chat.record.id, agentId: child.agentId, messageId: `workflow:${runId}`, role: 'tool', workflow: snapshot }
      : { type: 'workflowEvent', sessionId: chat.record.id, run: snapshot }),
    resolveMedia: async path => {
      if (!existsSync(path)) return undefined;
      try { return this.mediaItem(await this.media.putFile(path, chat.record.id), path.split(/[\\/]/).pop() || 'file'); } catch { return undefined; }
    },
  });
  activeRuns.set(runId, { process, chatId: chat.record.id, background: !!args.background, inputs: validation.values, workflowId: workflow.id });
  previousRuns.set(runId, { run, inputs: validation.values, hash });
  if (previousRuns.size > 200) previousRuns.delete(previousRuns.keys().next().value!);
  const cancelWatch = args.background ? undefined : setInterval(() => { if (chat.cancelRequested) process.cancel(); }, 100);
  const waitable: BackgroundRun | undefined = args.background ? { runId, name: workflow.manifest.name, owner: actor.owner, finished: Promise.resolve({ text: '' }), waiters: 0 } : undefined;
  const done = process.finished.then(async finished => {
    if (cancelWatch) clearInterval(cancelWatch);
    activeRuns.delete(runId);
    await appendRunRecord({ ...record, state: finished.state, endedAt: finished.endedAt, summary: finished.summary });
    const result = outcome(finished, process.outputs);
    if (waitable) {
      waitable.result = result;
      // An agent inside wait_for_workflows receives the result there, so it does not also arrive as a message.
      if (!waitable.waiters) queueUserMessage(actor.owner === chat.ownerId ? chat.record.id : [...this.childRuns].find(child => child.owner === actor.owner)?.agentId || chat.record.id, `Workflow ${finished.name} (${runId}) finished: ${result.text}`);
    }
    return result;
  }).catch(error => {
    if (cancelWatch) clearInterval(cancelWatch);
    activeRuns.delete(runId);
    const result: DelegateResult = { text: `Workflow ${runId} failed: ${error instanceof Error ? error.message : String(error)}`, isError: true };
    if (waitable) waitable.result = result;
    return result;
  });
  if (waitable) {
    waitable.finished = done;
    rememberBackgroundRun(waitable);
    return { text: `Workflow ${workflow.manifest.name} started in background. Run id: ${runId}. Keep working; call ${WAIT_WORKFLOWS} to wait for its result. If you do not wait, the result arrives as a message when it finishes.` };
  }
  return done;
}

export function cancelWorkflow(this: ExtensionHost, args: { runId?: string }): DelegateResult {
  const entry = args.runId && activeRuns.get(args.runId);
  if (!entry) return { text: 'Workflow run is not active.', isError: true };
  entry.process.cancel();
  return { text: `Cancelling workflow ${args.runId}.` };
}

/**
 * Waits for background workflow runs and returns their results. Without ids it waits for every unfinished
 * background run the caller started. A run that already finished returns its result at once.
 */
export async function waitWorkflows(this: ExtensionHost, chat: Chat, owner: string, args: Record<string, unknown>): Promise<DelegateResult> {
  const asked = Array.isArray(args.ids) ? args.ids.filter((item): item is string => typeof item === 'string') : undefined;
  const unknown = asked?.filter(runId => !backgroundRuns.has(runId)) || [];
  const runs = asked
    ? asked.map(runId => backgroundRuns.get(runId)).filter((run): run is BackgroundRun => !!run)
    : [...backgroundRuns.values()].filter(run => run.owner === owner && !run.result);
  if (!runs.length) {
    return {
      text: unknown.length ? `No background workflow run with id ${unknown.join(', ')}.` : 'No background workflows are running.',
      isError: !!unknown.length,
    };
  }
  const seconds = Number.isFinite(Number(args.timeout_seconds)) ? Math.max(0, Math.min(3000, Number(args.timeout_seconds))) : 1800;
  const pending = runs.filter(run => !run.result);
  let timer: NodeJS.Timeout | undefined;
  let poll: NodeJS.Timeout | undefined;
  let gaveWay = false;
  // Claude Code starts the other calls of the same message only after this one returns.
  const holdsCalls = (): boolean => owner === chat.ownerId
    ? chat.cli.waitHoldsCalls()
    : [...this.childRuns].find(child => child.owner === owner)?.waitHoldsCalls?.() ?? false;
  if (pending.length && seconds > 0) {
    const timeout = new Promise<void>(resolve => { timer = setTimeout(resolve, seconds * 1000); });
    // Cancelling the turn ends the wait; the runs themselves keep going.
    const stopped = new Promise<void>(resolve => {
      poll = setInterval(() => {
        if (holdsCalls()) gaveWay = true;
        if (gaveWay || chat.cancelRequested) resolve();
      }, 200);
    });
    const finished = args.any === true
      ? Promise.race(pending.map(run => run.finished))
      : Promise.all(pending.map(run => run.finished));
    for (const run of pending) run.waiters++;
    try {
      await Promise.race([finished, timeout, stopped]);
    } finally {
      clearTimeout(timer);
      if (poll) clearInterval(poll);
      for (const run of pending) run.waiters--;
    }
  }
  const reports = runs
    .filter(run => run.result)
    .map(run => `### ${run.name} (${run.runId})${run.result?.isError ? ' FAILED' : ''}\n${run.result?.text}`);
  const running = runs.filter(run => !run.result).map(run => `${run.name} (${run.runId})`);
  const text = [
    gaveWay && running.length ? WAIT_GAVE_WAY : '',
    reports.join('\n\n'),
    running.length ? `Still running: ${running.join(', ')}. Their results arrive as messages unless you wait again.` : '',
    unknown.length ? `Unknown ids: ${unknown.join(', ')}.` : '',
  ].filter(Boolean).join('\n\n');
  return { text: text || 'Nothing finished yet.', isError: !running.length && runs.every(run => run.result?.isError) };
}

export async function rerunWorkflow(this: ExtensionHost, chat: Chat, runId: string): Promise<DelegateResult> {
  const previous = previousRuns.get(runId);
  if (!previous) return { text: 'Workflow run is not available to re-run.', isError: true };
  return this.runWorkflow(chat, { owner: 'user', label: 'You', readOnly: false }, { path: previous.run.path, inputs: previous.inputs, background: true }, true, previous.hash);
}

export function workflowRunFolder(this: ExtensionHost, runId: string): string | undefined {
  return activeRuns.get(runId)?.process.run.runDir || previousRuns.get(runId)?.run.runDir;
}
