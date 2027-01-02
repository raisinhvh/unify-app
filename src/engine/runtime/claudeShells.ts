/**
 * Finds the shell processes of Claude Code's foreground commands, for the stuck-command watchdog. Claude Code starts one
 * shell per command directly below its own process. A command it moved to the background at its timeout is still a
 * foreground one here: nobody asked for it to keep running. Commands started with run_in_background (dev servers,
 * watchers) are left alone, and so is any shell that cannot be tied to one call.
 */
import type { ProcessSample } from './stuckCommands';

/** Claude Code's per-command shells: bash sources a shell snapshot; PowerShell reads its script from a variable. */
const SHELL_COMMAND = /[\\/]shell-snapshots[\\/]|CLAUDE_CODE_SHELL_LAUNCHER_SCRIPT/;
/** Commands that wait on purpose. */
const WAITS_ON_PURPOSE = /\b(?:sleep|Start-Sleep|Wait-Process|Wait-Event|timeout|until|wait)\b|\btail\s+(?:-\w+\s+)*-[fF]\b|\s-Wait\b/i;
/** Claude Code's own default timeout; a longer one means the agent expects a slow command. */
const DEFAULT_TIMEOUT_MS = 120_000;
/** Least idle time before a command that waits on purpose, or was given a long timeout, is stopped. */
export const PATIENT_IDLE_MS = 10 * 60_000;
/** True for a command that waits on purpose, or whose timeout shows the agent expects it to be slow. */
export function waitsOnPurpose(command: string, timeoutMs: unknown): boolean {
  return WAITS_ON_PURPOSE.test(command) || Number(timeoutMs) > DEFAULT_TIMEOUT_MS;
}

/** Process start times and event times come from different clocks reads. */
const CLOCK_SLACK_MS = 1_000;

interface ShellCall {
  command: string;
  background: boolean;
  patient: boolean;
  from: number;
  until?: number;
}

export class ClaudeShells {
  private readonly calls = new Map<string, ShellCall>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Notes a call that can start a shell (Bash, PowerShell, Monitor). */
  started(id: string, tool: string, input: Record<string, unknown>): void {
    if (!/^(?:Bash|PowerShell|Monitor)$/i.test(tool) || this.calls.has(id)) return;
    const command = typeof input.command === 'string' ? input.command : '';
    this.calls.set(id, {
      command,
      background: input.run_in_background === true || /^Monitor$/i.test(tool),
      patient: waitsOnPurpose(command, input.timeout),
      from: this.now(),
    });
  }

  finished(id: string): void {
    const call = this.calls.get(id);
    if (call) call.until = this.now();
  }

  /** True while a foreground command is running. */
  running(): boolean {
    return [...this.calls.values()].some(call => !call.background && call.until === undefined);
  }

  /** The foreground call that started this shell; undefined when it is a background one or cannot be told. */
  callOf(shell: ProcessSample): { command: string; patient: boolean } | undefined {
    const at = shell.startedAt;
    if (at === undefined) return undefined;
    const matches = [...this.calls.values()].filter(call => at >= call.from - CLOCK_SLACK_MS && at <= (call.until ?? Infinity) + CLOCK_SLACK_MS);
    if (!matches.length || matches.some(call => call.background)) return undefined;
    return { command: matches.length === 1 ? matches[0].command : '', patient: matches.some(call => call.patient) };
  }

  /** The foreground command shells directly below Claude Code. */
  shells(samples: ProcessSample[], rootPid: number): ProcessSample[] {
    return samples.filter(sample => sample.ppid === rootPid && SHELL_COMMAND.test(sample.command) && !!this.callOf(sample));
  }
}
