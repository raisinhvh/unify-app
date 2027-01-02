/**
 * Tells the stuck-command watchdog which of the DSH runtime's command runners were started with run_in_background. Those
 * are meant to keep running and are left alone. A runner is tied to its call by the command text on its command line.
 */
import { PATIENT_IDLE_MS, waitsOnPurpose } from './claudeShells';
import { commandRunners, ProcessSample, RunnerRules } from './stuckCommands';

interface ShellCall {
  background: boolean;
  patient: boolean;
}

/** Oldest commands are forgotten above this. */
const MAX_CALLS = 2_000;

/** Quoting, escaping and line breaks differ between the call and the process's command line. */
function plain(text: string): string {
  return text.replace(/[\s"'`\\]+/g, '');
}

export class DshShells {
  private readonly calls = new Map<string, ShellCall>();

  /** Notes a tool call as the runtime announces it. */
  started(tool: unknown, input: unknown): void {
    if ((tool !== 'pwsh' && tool !== 'bash') || !input || typeof input !== 'object') return;
    const { command, run_in_background: background, timeoutMs } = input as Record<string, unknown>;
    if (typeof command !== 'string') return;
    const key = plain(command);
    if (!key) return;
    const earlier = this.calls.get(key);
    this.calls.delete(key);
    this.calls.set(key, {
      // The same command may still be running from an earlier background call.
      background: background === true || !!earlier?.background,
      patient: waitsOnPurpose(command, timeoutMs) || !!earlier?.patient,
    });
    if (this.calls.size > MAX_CALLS) this.calls.delete(this.calls.keys().next().value as string);
  }

  /** The call behind a runner: the longest known command on its command line. */
  private callOf(runner: ProcessSample): ShellCall | undefined {
    const line = plain(runner.command);
    let best = '';
    for (const key of this.calls.keys()) if (key.length > best.length && line.includes(key)) best = key;
    return this.calls.get(best);
  }

  readonly rules: RunnerRules = {
    find: (samples, rootPid) => commandRunners(samples, rootPid).filter(runner => !this.callOf(runner)?.background),
    idleMs: (runner, idleMs) => (this.callOf(runner)?.patient ? Math.max(idleMs, PATIENT_IDLE_MS) : idleMs),
  };
}
