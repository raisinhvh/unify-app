/** Runs one check's command: batches, timeout, cancelling the whole process tree, and the end of the output. */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { terminateProcessTree } from '../runtime/cancellation';
import { buildCommands, FILES_PLACEHOLDER } from './match';
import { CHECK_LIMITS, type CheckDefinition } from './types';

export interface CheckResult {
  outcome: 'passed' | 'failed' | 'timedOut' | 'cancelled';
  exitCode: number | null;
  output: string;
  /** The output was longer than what is kept. */
  truncated: boolean;
}

interface CommandOptions { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal }

/** How long after the shell exits its output may still arrive; a grandchild can hold the pipes open for ever. */
const DRAIN_MS = 2000;

function runCommand(command: string, options: CommandOptions): Promise<CheckResult> {
  return new Promise(done => {
    let output = '';
    let truncated = false;
    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let drain: ReturnType<typeof setTimeout> | undefined;
    const append = (text: string): void => {
      output += text;
      if (output.length <= CHECK_LIMITS.output) return;
      output = output.slice(-CHECK_LIMITS.output);
      truncated = true;
    };
    let abort: (() => void) | undefined;
    const finish = (outcome: CheckResult['outcome'], exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(drain);
      if (abort) options.signal?.removeEventListener('abort', abort);
      done({ outcome, exitCode, output, truncated });
    };
    const exited = (code: number | null): void => finish(code === 0 ? 'passed' : 'failed', code);
    if (options.signal?.aborted) { finish('cancelled', null); return; }
    try {
      const child = spawn(command, { cwd: options.cwd, env: options.env, shell: true, windowsHide: true, detached: process.platform !== 'win32', stdio: 'pipe' });
      child.stdin.end();
      child.stdout.setEncoding('utf8').on('data', append);
      child.stderr.setEncoding('utf8').on('data', append);
      child.on('error', error => { append(String(error)); finish('failed', null); });
      child.on('close', exited);
      child.on('exit', code => { drain = setTimeout(() => { terminateProcessTree(child); exited(code); }, DRAIN_MS); });
      const stop = (outcome: 'timedOut' | 'cancelled'): void => { terminateProcessTree(child); finish(outcome, null); };
      timeout = setTimeout(() => stop('timedOut'), options.timeoutMs);
      abort = () => stop('cancelled');
      options.signal?.addEventListener('abort', abort, { once: true });
    } catch (error) {
      append(String(error));
      finish('failed', null);
    }
  });
}

/** The folder a check runs in, or undefined when its cwd leaves the project. */
export function runFolder(root: string, cwd: string | undefined): string | undefined {
  const folder = resolve(root, cwd || '.');
  const rel = relative(resolve(root), folder);
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? undefined : folder;
}

/**
 * Runs a check over `files` (project-relative, already matched; deleted ones included). Undefined when its command
 * takes `{files}` and none of them is left to name.
 */
export async function runCheck(definition: CheckDefinition, root: string, files: string[], signal?: AbortSignal): Promise<CheckResult | undefined> {
  const folder = runFolder(root, definition.cwd);
  if (!folder || !existsSync(folder)) {
    return { outcome: 'failed', exitCode: null, output: `The folder to run in does not exist: ${definition.cwd}`, truncated: false };
  }
  const local = (file: string): string => relative(folder, join(root, file)).replaceAll('\\', '/');
  const present = files.filter(file => existsSync(join(root, file))).map(local);
  const commands = buildCommands(definition.command, present);
  if (!commands.length && definition.command.includes(FILES_PLACEHOLDER)) return undefined;
  const list = join(tmpdir(), `unify-check-${randomUUID()}.txt`);
  writeFileSync(list, files.map(file => `${local(file)}\n`).join(''));
  const deadline = Date.now() + (definition.timeoutSeconds ?? CHECK_LIMITS.timeoutSeconds) * 1000;
  const result: CheckResult = { outcome: 'passed', exitCode: 0, output: '', truncated: false };
  try {
    for (const command of commands) {
      const batch = await runCommand(command, { cwd: folder, env: { ...process.env, UNIFY_CHANGED_FILES: list }, timeoutMs: Math.max(1, deadline - Date.now()), signal });
      const stopped = batch.outcome === 'timedOut' || batch.outcome === 'cancelled';
      // Keep what failed: a later batch that passes must not push the errors out of the kept tail.
      if (batch.outcome !== 'passed' || result.outcome === 'passed') {
        const output = result.output + batch.output;
        result.truncated ||= batch.truncated || output.length > CHECK_LIMITS.output;
        result.output = output.slice(-CHECK_LIMITS.output);
      }
      if (stopped || (batch.outcome === 'failed' && result.outcome === 'passed')) {
        result.outcome = batch.outcome;
        result.exitCode = batch.exitCode;
      }
      if (stopped) break;
    }
  } finally {
    rmSync(list, { force: true });
  }
  if (result.outcome === 'timedOut') result.output += `\nTimed out after ${definition.timeoutSeconds ?? CHECK_LIMITS.timeoutSeconds} seconds.`;
  return result;
}
