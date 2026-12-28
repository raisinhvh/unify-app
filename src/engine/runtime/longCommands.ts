/**
 * Long Bash commands on Windows. Claude Code refuses to start a Bash command once the whole shell line passes about
 * 8,000 characters, after the agent has already written all of it (usually a heredoc patch script). The PreToolUse hook
 * saves such a command to a script file and runs that instead. It is sourced, so cd, variables and exit codes behave
 * as if the command had run directly.
 *
 * Approvals must judge what really runs: every permission check passes its input through originalCommandInput().
 */
import * as fs from 'fs';
import * as path from 'path';
import { spillDir } from './contextGuards';

/** Shell-quoted length above which a command is moved to a file. Well under the limit, which also covers Claude Code's own wrapper. */
export const LONG_COMMAND_CHARS = 5_000;

const SCRIPT_NAME = /^long-command-[\w-]+\.sh$/;

/** Length once wrapped in single quotes, where each quote inside becomes '"'"'. */
function quotedLength(command: string): number {
  return command.length + 4 * (command.split("'").length - 1);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

/** The short command that runs a saved copy of `command`, or undefined when it can run as it is. */
export function shortenLongCommand(command: string, dir = spillDir(), platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== 'win32' || quotedLength(command) <= LONG_COMMAND_CHARS) return undefined;
  const file = path.join(dir, `long-command-${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}.sh`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, command.endsWith('\n') ? command : `${command}\n`, 'utf8');
  } catch {
    return undefined;
  }
  return `. ${shellQuote(file.replace(/\\/g, '/'))}`;
}

/** `input` with the full command put back when it runs a file saved by shortenLongCommand(); otherwise `input` itself. */
export function originalCommandInput(input: Record<string, unknown>, dir = spillDir()): Record<string, unknown> {
  if (typeof input.command !== 'string' || !input.command.startsWith(". '")) return input;
  const name = path.posix.basename(input.command.slice(3, -1));
  if (!SCRIPT_NAME.test(name)) return input;
  const file = path.join(dir, name);
  if (input.command !== `. ${shellQuote(file.replace(/\\/g, '/'))}`) return input;
  try {
    return { ...input, command: fs.readFileSync(file, 'utf8') };
  } catch {
    return input;
  }
}
