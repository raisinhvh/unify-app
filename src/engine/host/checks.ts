/** Automatic checks: the turn-end runner, the agents' tool and the Checks screen's requests. */
import type { Host as ExtensionHost } from '../extension';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import type { DelegateResult } from '../delegate/host';
import type { SidebarHostMessage } from '../sidebar/view';
import { matchFiles } from '../checks/match';
import { decideFailure, failureSignature, freshAttempts, type Attempts, type StopReason } from '../checks/policy';
import { runCheck, type CheckResult } from '../checks/run';
import {
  appendRun, checkMemory, findCheck, listChecks, pathKey, readRuns, removeCheck, trustCheck, trustOf, updateMemory, validateDefinition, writeCheck, type CheckFile,
} from '../checks/store';
import { CHECK_ACTIONS, type CheckAction } from '../checks/tool';
import {
  CHECK_LIMITS, type CheckDefinition, type CheckOutcome, type CheckReply, type CheckRequest, type CheckRunRecord, type CheckScope, type CheckState, type CheckSummary,
} from '../checks/types';
import { featureOn } from '../unify/optionalFeatures';
import type { Actor, Chat } from './types';

const PARALLEL = 3;
const MAX_FILES = 20_000;
const SKIPPED_FOLDERS = new Set(['.git', 'node_modules', '.venv', 'venv', 'dist', 'build', '.next', '.turbo', '.npm-cache']);

/** What one chat's checks did since the user's last message. */
interface ChatChecks {
  /** Project-relative files changed by the turns since then. */
  changed: Set<string>;
  /** The files still wait for a passing run, so the next user message keeps them. */
  carry: boolean;
  /** By check file. */
  attempts: Map<string, Attempts>;
  /** Checks the agent was sent back for and that have not passed since. */
  fixing: Set<string>;
  turnSkips: Set<string>;
}

interface HostChecks {
  chats: Map<string, ChatChecks>;
  /** Runs in progress by check file, so the screen can show and cancel them. */
  running: Map<string, Set<AbortController>>;
  manual: Set<AbortController>;
  /** The folder the Checks screen last asked about. */
  screenProject?: string;
}

const hosts = new WeakMap<ExtensionHost, HostChecks>();
const locks = new Map<string, Promise<void>>();

function hostChecks(host: ExtensionHost): HostChecks {
  let state = hosts.get(host);
  if (!state) hosts.set(host, state = { chats: new Map(), running: new Map(), manual: new Set() });
  return state;
}

function chatChecks(host: ExtensionHost, chatId: string): ChatChecks {
  const all = hostChecks(host).chats;
  let state = all.get(chatId);
  if (!state) all.set(chatId, state = { changed: new Set(), carry: false, attempts: new Map(), fixing: new Set(), turnSkips: new Set() });
  return state;
}

/** Runs `work` once no other chat runs the same thing; undefined when cancelled first. */
async function withLock<T>(key: string, signal: AbortSignal, work: () => Promise<T>): Promise<T | undefined> {
  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>(done => { release = done; });
  const tail = previous.then(() => mine);
  locks.set(key, tail);
  try {
    await Promise.race([previous, new Promise<void>(done => {
      if (signal.aborted) done();
      else signal.addEventListener('abort', () => done(), { once: true });
    })]);
    return signal.aborted ? undefined : await work();
  } finally {
    release();
    void tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
  }
}

/** One run, visible on the Checks screen and cancellable from it. */
async function execute(host: ExtensionHost, check: CheckFile, root: string, files: string[], signal: AbortSignal): Promise<CheckResult | undefined> {
  const state = hostChecks(host);
  const key = pathKey(check.path);
  const controller = new AbortController();
  const forward = (): void => controller.abort();
  signal.addEventListener('abort', forward, { once: true });
  if (signal.aborted) forward();
  const cancelled: CheckResult = { outcome: 'cancelled', exitCode: null, output: '', truncated: false };
  const active = state.running.get(key) ?? new Set<AbortController>();
  state.running.set(key, active.add(controller));
  try {
    host.postCheckState();
    let ran = false;
    const result = await withLock(`${key}\n${pathKey(root)}`, controller.signal, () => {
      ran = true;
      return runCheck(check.definition!, root, files, controller.signal);
    });
    return ran ? result : cancelled;
  } finally {
    signal.removeEventListener('abort', forward);
    active.delete(controller);
    if (!active.size) state.running.delete(key);
  }
}

function record(check: CheckFile, outcome: CheckOutcome, startedAt: number, files: string[], extra: Partial<CheckRunRecord> = {}, chat?: Chat): CheckRunRecord {
  const run: CheckRunRecord = {
    id: randomUUID(), checkId: check.id, outcome, startedAt, endedAt: Date.now(), files: files.slice(0, 50), attempt: 0,
    ...(chat ? { chatId: chat.record.id, chatName: chat.record.name } : {}), ...extra,
  };
  appendRun(check, run);
  return run;
}

const resultFields = (result: CheckResult): Partial<CheckRunRecord> => ({ exitCode: result.exitCode, output: result.output });

function note(host: ExtensionHost, chat: Chat, key: string, icon: string, text: string): void {
  host.sidebar.postMessage({ type: 'noteMessage', sessionId: chat.record.id, entryId: `check:${chat.turnEntryId}:${key}`, icon, text });
}

/** Called as a turn starts: a message from the user starts the attempt counts over. */
export function beginCheckTurn(this: ExtensionHost, chat: Chat, options: { internal?: boolean; job?: boolean }): void {
  if (options.internal || options.job) return;
  const state = chatChecks(this, chat.record.id);
  state.attempts.clear();
  state.fixing.clear();
  state.turnSkips.clear();
  if (!state.carry) state.changed.clear();
  state.carry = false;
}

/** The "3 errors in Shop.luau" part of a note, when the output says. */
function failureSummary(output: string, files: string[]): string {
  const counts = [...output.matchAll(/\b([1-9]\d*) (errors?|failures?|problems?|failing|failed)\b/gi)];
  const count = counts.at(-1);
  if (!count) return '';
  return ` ${count[1]} ${count[2]}${files.length === 1 ? ` in ${basename(files[0])}` : ''}`;
}

const times = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : word.endsWith('x') ? 'es' : 's'}`;

function stopText(name: string, stop: StopReason, attempts: number, result: CheckResult, files: string[]): string {
  const summary = failureSummary(result.output, files);
  const what = result.outcome === 'timedOut' ? `${name} ran out of time`
    : stop === 'knownFailure' ? `${name} still fails as it did before, so I left it`
    : stop === 'sameFailure' ? `${name} fails the same way after a fix, so I stopped`
    : attempts ? `${name} still fails after ${times(attempts, 'fix')}, so I stopped`
    : `${name} failed`;
  return `${what}.${summary ? `${summary}.` : ''}`;
}

function fixPrompt(failures: { check: CheckFile; result: CheckResult; left: number }[]): string {
  const blocks = failures.map(({ check, result, left }) => [
    `## ${check.definition!.name} (${check.id})`,
    `Command: ${check.definition!.command}`,
    result.outcome === 'timedOut' ? 'It timed out.' : `Exit code: ${result.exitCode ?? 'none'}`,
    left ? `Attempts left after this one: ${left}` : 'This is the last attempt.',
    'End of the output:',
    '````',
    result.output.trim() || '(no output)',
    '````',
  ].join('\n'));
  return [
    'Automatic checks failed after your turn. Fix the cause, then end your turn; Unify runs them again by itself.',
    ...blocks,
    'Do not weaken, disable or edit a check to make it pass. If a failure is unrelated to your work or was there before, call automatic_checks with action "skip", the check, an honest reason and scope "turn" or "chat".',
  ].join('\n\n');
}

interface TurnEnd { completed: boolean; continueTask: boolean; job?: boolean }

/**
 * Runs the checks the turn's changes match, after the changes settled and while the chat still reads as busy.
 * Returns the prompt that sends the agent back, or undefined. Never throws.
 */
export async function finishCheckTurn(this: ExtensionHost, chat: Chat, turn: TurnEnd): Promise<string | undefined> {
  let watch: ReturnType<typeof setInterval> | undefined;
  try {
    if (chat.record.noFolder || !featureOn('features.checks')) return undefined;
    const id = chat.record.id;
    const state = chatChecks(this, id);
    for (const file of chat.mirror.turnChanges?.() ?? []) state.changed.add(file.replaceAll('\\', '/'));
    if (!turn.completed || turn.continueTask || turn.job || chat.jobActive || !state.changed.size) return undefined;
    // Background subagents still edit: the turn that takes their results is checked instead.
    if ([...chat.background?.values() ?? []].some(task => !task.done)) {
      state.carry = true;
      return undefined;
    }
    const project = this.projectRoot(chat.record).uri.fsPath;
    const root = chat.mirror.cwd;
    const due: { check: CheckFile; files: string[] }[] = [];
    for (const check of listChecks(project)) {
      const key = pathKey(check.path);
      const sentBack = state.fixing.has(key);
      if (!check.definition || !trustOf(check)) {
        // Editing the check is not a way out of a failure the user should hear about.
        if (sentBack) {
          state.fixing.delete(key);
          const name = check.definition?.name ?? check.slug;
          note(this, chat, check.id, 'error', check.definition
            ? `${name} was changed outside Unify, so it did not run. It had been failing.`
            : `${name} can no longer be read, so it did not run. It had been failing.`);
        }
        continue;
      }
      if (check.definition.enabled === false || state.turnSkips.has(key)) continue;
      const memory = checkMemory(check);
      if (memory.paused || memory.chatSkips?.[id] !== undefined) continue;
      const files = matchFiles(check.definition, state.changed);
      if (files.length) due.push({ check, files });
    }
    if (!due.length) { state.carry = false; return undefined; }

    const controller = new AbortController();
    const stopped = (): boolean => chat.cancelRequested || this.deletedSessions.has(id);
    if (stopped()) controller.abort();
    watch = setInterval(() => { if (stopped()) controller.abort(); }, 100);
    this.postRun(id, 'tool', 'Checking…');

    const results: ({ startedAt: number; result: CheckResult } | undefined)[] = [];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(PARALLEL, due.length) }, async () => {
      while (next < due.length) {
        const index = next++;
        const startedAt = Date.now();
        try {
          const result = await execute(this, due[index].check, root, due[index].files, controller.signal);
          if (result) results[index] = { startedAt, result };
        } catch (error) {
          this.output.appendLine(`Automatic check ${due[index].check.id} could not run: ${String(error)}`);
        }
      }
    }));

    const failures: { check: CheckFile; result: CheckResult; left: number }[] = [];
    for (let index = 0; index < due.length; index++) {
      const ran = results[index];
      if (!ran) continue;
      const { check, files } = due[index];
      const { result, startedAt } = ran;
      const key = pathKey(check.path);
      const folder = pathKey(project);
      const name = check.definition!.name;
      const message = state.attempts.get(key) ?? freshAttempts();
      const attempt = message.attempts;
      if (result.outcome === 'cancelled') {
        record(check, 'cancelled', startedAt, files, { attempt }, chat);
        continue;
      }
      if (result.outcome === 'passed') {
        const fixed = state.fixing.delete(key);
        state.attempts.set(key, { ...message, lastSignature: undefined });
        updateMemory(check, memory => { delete memory.folders?.[folder]; });
        record(check, fixed ? 'fixed' : 'passed', startedAt, files, { attempt, ...resultFields(result) }, chat);
        if (fixed) note(this, chat, check.id, 'check_circle', `${name} passes now, after ${times(attempt, 'fix')}.`);
        continue;
      }
      const signature = result.outcome === 'timedOut' ? failureSignature('timed out', null)
        : failureSignature(result.output, result.exitCode, [root, project], result.truncated);
      const maxFixes = check.definition!.maxFixes ?? CHECK_LIMITS.maxFixes;
      const before = checkMemory(check);
      const decision = decideFailure(signature, maxFixes, message, { streak: 0, ...before.folders?.[folder], paused: !!before.paused });
      state.attempts.set(key, decision.message);
      updateMemory(check, memory => {
        const { known, streak, paused } = decision.remembered;
        if (paused) memory.paused = true;
        memory.folders = { ...memory.folders, [folder]: { known, streak } };
      });
      record(check, result.outcome, startedAt, files, { attempt, ...resultFields(result), ...(decision.stop ? { stopped: decision.stop } : {}) }, chat);
      if (!decision.stop) {
        failures.push({ check, result, left: maxFixes - decision.message.attempts });
        continue;
      }
      state.fixing.delete(key);
      const paused = decision.pausedNow ? ' It is paused until you resume it on the Checks screen.' : '';
      note(this, chat, check.id, decision.pausedNow ? 'pause_circle' : 'error', stopText(name, decision.stop, attempt, result, files) + paused);
    }

    if (controller.signal.aborted) { state.carry = true; return undefined; }
    // A message the user queued goes first; its turn ends in another run over the same files.
    state.carry = failures.length > 0;
    if (!failures.length || chat.queue.length) return undefined;
    for (const { check } of failures) state.fixing.add(pathKey(check.path));
    return fixPrompt(failures);
  } catch (error) {
    this.output.appendLine(`Automatic checks failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    return undefined;
  } finally {
    if (watch) {
      clearInterval(watch);
      this.postCheckState();
    }
  }
}

function summarize(host: ExtensionHost, check: CheckFile): CheckSummary {
  const trust = trustOf(check);
  const runs = readRuns(check);
  const memory = checkMemory(check);
  const finished = runs.find(run => run.outcome !== 'cancelled' && run.outcome !== 'skipped');
  const state: CheckState = !check.definition ? 'invalid'
    : !trust ? 'needsApproval'
    : check.definition.enabled === false ? 'off'
    : hostChecks(host).running.has(pathKey(check.path)) ? 'running'
    : memory.paused ? 'paused'
    : !finished ? 'idle'
    : finished.outcome === 'passed' || finished.outcome === 'fixed' ? 'passed' : 'failed';
  const count = (...outcomes: CheckOutcome[]): number => runs.filter(run => outcomes.includes(run.outcome)).length;
  const sessions = host.sessions();
  return {
    id: check.id,
    scope: check.scope,
    path: check.path,
    ...(check.definition ? { definition: check.definition } : {}),
    state,
    ...(check.error ? { error: check.error } : {}),
    ...(trust?.createdBy ? { createdBy: trust.createdBy } : {}),
    ...(check.updatedAt ? { updatedAt: check.updatedAt } : {}),
    ...(runs[0] ? { lastRun: runs[0] } : {}),
    counts: { passed: count('passed'), fixed: count('fixed'), failed: count('failed', 'timedOut'), skipped: count('skipped') },
    skippedChats: Object.entries(memory.chatSkips ?? {}).flatMap(([chatId, reason]) => {
      const session = sessions.find(item => item.id === chatId);
      return session ? [{ chatId, chatName: session.name, reason }] : [];
    }),
  };
}

function reply(host: ExtensionHost, message: CheckReply): void {
  host.sidebar.postMessage(message as unknown as SidebarHostMessage);
}

/** Pushes the list for the project the Checks screen shows. */
export function postCheckState(this: ExtensionHost): void {
  try {
    const project = hostChecks(this).screenProject ?? this.currentProject()?.path;
    reply(this, { type: 'checkState', project, items: listChecks(project).map(check => summarize(this, check)) });
  } catch (error) {
    this.output.appendLine(`Could not list automatic checks: ${String(error)}`);
  }
}

/** The files a run outside a turn covers: what git would list, else everything outside the usual build folders. */
async function projectFiles(root: string): Promise<string[]> {
  const listed = await new Promise<string[] | undefined>(done => {
    execFile('git', ['ls-files', '-z', '-co', '--exclude-standard'], { cwd: root, windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout) => done(error ? undefined : stdout.split('\0').filter(Boolean)));
  });
  if (listed) return listed.filter(file => existsSync(join(root, file)));
  const files: string[] = [];
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (files.length >= MAX_FILES) return;
      const full = join(folder, entry.name);
      if (entry.isDirectory()) { if (!SKIPPED_FOLDERS.has(entry.name)) await walk(full); }
      else if (entry.isFile()) files.push(relative(root, full).replaceAll('\\', '/'));
    }
  };
  await walk(root);
  return files;
}

/** A run from the Checks screen: every file the check matches, no agent involved. */
async function runFromScreen(host: ExtensionHost, check: CheckFile, project: string): Promise<void> {
  const state = hostChecks(host);
  const controller = new AbortController();
  state.manual.add(controller);
  const startedAt = Date.now();
  try {
    const files = matchFiles(check.definition!, await projectFiles(project));
    const result = files.length ? await execute(host, check, project, files, controller.signal) : undefined;
    if (!result) {
      reply(host, { type: 'checkError', message: `No file in the project matches "${check.definition!.name}".` });
      return;
    }
    record(check, result.outcome, startedAt, files, resultFields(result));
    if (result.outcome === 'cancelled') return;
    updateMemory(check, memory => {
      if (result.outcome === 'passed') delete memory.paused;
      delete memory.folders;
    });
  } finally {
    state.manual.delete(controller);
    host.postCheckState();
  }
}

export function manualCheckRuns(this: ExtensionHost): number {
  return hosts.get(this)?.manual.size ?? 0;
}

export function stopChecks(this: ExtensionHost): void {
  for (const controllers of hosts.get(this)?.running.values() ?? []) for (const controller of controllers) controller.abort();
}

export async function handleCheckRequest(this: ExtensionHost, message: CheckRequest): Promise<void> {
  const requestId = 'requestId' in message ? message.requestId : undefined;
  try {
    const picked = typeof message.project === 'string' && message.project ? message.project : undefined;
    const project = picked ?? this.currentProject()?.path;
    hostChecks(this).screenProject = picked;
    const existing = (id: string): CheckFile => {
      const check = listChecks(project).find(item => item.id === id);
      if (!check) throw new Error('That check no longer exists.');
      return check;
    };
    switch (message.type) {
      case 'checkList': break;
      case 'checkRuns':
        reply(this, { type: 'checkRunList', requestId: message.requestId, id: message.id, runs: readRuns(existing(message.id)) });
        return;
      case 'saveCheck': {
        const saved = writeCheck({ scope: message.scope, project, id: message.id, definition: message.definition, createdBy: 'You' });
        reply(this, { type: 'checkSaved', requestId: message.requestId, item: summarize(this, saved) });
        break;
      }
      case 'removeCheck':
        removeCheck(existing(message.id));
        reply(this, { type: 'checkRemoved', requestId: message.requestId, id: message.id });
        break;
      case 'setCheckEnabled': {
        const check = existing(message.id);
        if (!check.definition) throw new Error(check.error);
        writeCheck({ scope: check.scope, project, id: check.id, definition: { ...check.definition, enabled: message.enabled }, createdBy: trustOf(check) ? 'You' : undefined });
        break;
      }
      case 'approveCheck': {
        const check = existing(message.id);
        if (!check.definition) throw new Error(check.error);
        trustCheck(check.path);
        break;
      }
      case 'resumeCheck':
        updateMemory(existing(message.id), memory => { delete memory.paused; delete memory.folders; });
        break;
      case 'unskipCheck':
        updateMemory(existing(message.id), memory => { delete memory.chatSkips?.[message.chatId]; });
        break;
      case 'runCheck': {
        const check = existing(message.id);
        if (!check.definition) throw new Error(check.error);
        if (!trustOf(check)) throw new Error('This check was changed outside Unify. Allow it before running it.');
        if (!project) throw new Error('Open a project to run this check in.');
        if (hostChecks(this).running.has(pathKey(check.path))) throw new Error('This check is already running.');
        // Not awaited: the screen's cancel must get through while it runs.
        void runFromScreen(this, check, project).catch(error => reply(this, { type: 'checkError', message: error instanceof Error ? error.message : String(error) }));
        return;
      }
      case 'cancelCheck':
        for (const controller of hostChecks(this).running.get(pathKey(existing(message.id).path)) ?? []) controller.abort();
        break;
    }
    this.postCheckState();
  } catch (error) {
    reply(this, { type: 'checkError', ...(requestId ? { requestId } : {}), message: error instanceof Error ? error.message : String(error) });
  }
}

function listText(host: ExtensionHost, chat: Chat, project: string): string {
  const checks = listChecks(project);
  if (!checks.length) return 'There are no automatic checks yet.';
  const state = chatChecks(host, chat.record.id);
  return checks.map(check => {
    const summary = summarize(host, check);
    const definition = check.definition;
    if (!definition) return `- ${check.id} [invalid] ${check.error}`;
    const skipped = checkMemory(check).chatSkips?.[chat.record.id] !== undefined ? ', skipped in this chat'
      : state.turnSkips.has(pathKey(check.path)) ? ', skipped this turn' : '';
    return `- ${check.id} "${definition.name}" [${summary.state}${skipped}] when ${definition.when.join(', ')}${definition.ignore?.length ? ` except ${definition.ignore.join(', ')}` : ''}: ${definition.command}${definition.cwd ? ` (in ${definition.cwd})` : ''}`;
  }).join('\n');
}

const SAVED_FIELDS = ['name', 'description', 'when', 'ignore', 'command', 'cwd', 'timeoutSeconds', 'maxFixes', 'enabled'] as const;

/** An agent's automatic_checks call. */
export async function checksTool(this: ExtensionHost, chat: Chat, actor: Actor, args: Record<string, unknown>): Promise<DelegateResult> {
  const fail = (text: string): DelegateResult => ({ text, isError: true });
  const action = args.action as CheckAction;
  if (!CHECK_ACTIONS.includes(action)) return fail(`"action" must be one of ${CHECK_ACTIONS.join(', ')}.`);
  if (chat.record.noFolder) return fail('This chat has no project, so it has no automatic checks.');
  try {
    const project = this.projectRoot(chat.record).uri.fsPath;
    if (action === 'list') return { text: listText(this, chat, project) };
    const reference = typeof args.check === 'string' ? args.check.trim() : '';
    let check = reference ? findCheck(project, reference) : undefined;
    if (reference && !check) return fail(`There is no check "${reference}". Use action "list".`);
    if (action === 'save') {
      if (!check && typeof args.name === 'string') check = findCheck(project, args.name);
    } else if (!check) return fail(`"check" is required for ${action}.`);
    const id = chat.record.id;
    const key = check && pathKey(check.path);

    if (action === 'skip' || action === 'unskip') {
      const target = check!;
      const state = chatChecks(this, id);
      if (action === 'unskip') {
        state.turnSkips.delete(key!);
        updateMemory(target, memory => { delete memory.chatSkips?.[id]; });
        this.postCheckState();
        return { text: `${target.id} runs again in this chat.` };
      }
      const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 500) : '';
      if (!reason) return fail('Skipping needs an honest "reason"; the user sees it.');
      if (args.scope !== 'turn' && args.scope !== 'chat') return fail('"scope" must be "turn" or "chat".');
      if (args.scope === 'turn') state.turnSkips.add(key!);
      else updateMemory(target, memory => { memory.chatSkips = { ...memory.chatSkips, [id]: reason }; });
      state.fixing.delete(key!);
      const name = target.definition?.name ?? target.slug;
      record(target, 'skipped', Date.now(), [], { reason, attempt: state.attempts.get(key!)?.attempts ?? 0 }, chat);
      note(this, chat, `skip:${target.id}`, 'skip_next', `${name} skipped ${args.scope === 'turn' ? 'this time' : 'for this chat'}: ${reason}`);
      this.postCheckState();
      return { text: `Skipped ${target.id} ${args.scope === 'turn' ? 'until the user\'s next message' : 'for the rest of this chat'}. The user was told.` };
    }

    if (action === 'run') {
      const target = check!;
      if (!target.definition) return fail(target.error!);
      if (!trustOf(target)) return fail('This check was changed outside Unify and does not run until the user allows it.');
      await chat.mirror.scan();
      const changed = [...chatChecks(this, id).changed, ...chat.mirror.turnChanges?.() ?? []];
      let files = matchFiles(target.definition, changed);
      if (!files.length) files = matchFiles(target.definition, await projectFiles(chat.mirror.cwd));
      if (!files.length) return fail('No file matches this check.');
      const controller = new AbortController();
      const watch = setInterval(() => { if (chat.cancelRequested) controller.abort(); }, 100);
      const startedAt = Date.now();
      try {
        const result = await execute(this, target, chat.mirror.cwd, files, controller.signal);
        if (!result) return { text: 'None of the matching files can be put on the command line, so nothing ran.' };
        record(target, result.outcome, startedAt, files, resultFields(result), chat);
        if (result.outcome === 'passed') updateMemory(target, memory => { delete memory.folders?.[pathKey(project)]; });
        return { text: `${result.outcome}${result.exitCode === null ? '' : ` (exit code ${result.exitCode})`}\n${result.output}`, isError: result.outcome !== 'passed' };
      } finally {
        clearInterval(watch);
        this.postCheckState();
      }
    }

    if (actor.owner !== chat.ownerId || actor.readOnly || this.jobReadOnly(chat)) return fail(`Only the main agent may ${action} checks. You may list, run and skip them.`);
    const approve = async (verb: string, name: string, command: string): Promise<string | undefined> => {
      const verdict = await this.decideApproval(chat, actor, `${verb} automatic check ${name}: ${command}`, { tool: 'Bash', input: { command } });
      return verdict === true ? undefined : typeof verdict === 'string' ? verdict : 'The user did not allow this.';
    };
    const agent = chat.record.agentName || 'Main';

    if (action === 'save') {
      const given = Object.fromEntries(SAVED_FIELDS.filter(field => args[field] !== undefined).map(field => [field, args[field]]));
      const definition = { ...check?.definition, ...given } as CheckDefinition;
      const scope: CheckScope = args.scope === 'global' || args.scope === 'project' ? args.scope : check?.scope ?? 'project';
      // Invalid input is reported before the user is asked anything.
      const valid = validateDefinition(definition);
      const refused = await approve('Save', valid.name, valid.command);
      if (refused) return fail(refused);
      const saved = writeCheck({ scope, project, id: check?.id, definition: valid, createdBy: agent });
      this.postCheckState();
      return { text: `Saved ${saved.id}. It runs when a turn changes ${valid.when.join(', ')}.` };
    }

    const target = check!;
    const name = target.definition?.name ?? target.slug;
    const command = target.definition?.command ?? target.path;
    const verb = { remove: 'Remove', enable: 'Turn on', disable: 'Turn off', resume: 'Resume' }[action];
    const refused = await approve(verb, name, command);
    if (refused) return fail(refused);
    if (action === 'remove') removeCheck(target);
    else if (action === 'resume') updateMemory(target, memory => { delete memory.paused; delete memory.folders; });
    else {
      if (!target.definition) return fail(target.error!);
      writeCheck({ scope: target.scope, project, id: target.id, definition: { ...target.definition, enabled: action === 'enable' }, createdBy: trustOf(target) ? agent : undefined });
    }
    this.postCheckState();
    return { text: `${verb}: ${target.id} done.` };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}
