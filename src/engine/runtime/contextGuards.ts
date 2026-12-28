/**
 * Context guards: keep huge files and huge command output out of an agent's context, on every route.
 * Shared contract — owner: main agent. Route owners only call into this module.
 *
 *   Read guard     a whole-file read of a big text file is refused with a message telling the agent the file's size and
 *                  to read it in ranges (offset/limit, read_file ranges) or search it first. An explicit window always passes.
 *   Output spill   command output bigger than OUTPUT_SPILL is saved to a file under spillDir(); the agent gets the head, the
 *                  tail and the file's path, and reads or searches the rest from that file.
 *
 * Routes (each route's owner wires its own file):
 *   Claude Code    PreToolUse / PostToolUse hooks in `--settings` (runtime/oauthCli.ts) running the bundled
 *                  dist/context-hook.js (src/engine/contextHook.ts) through contextHookCommand().
 *   Codex CLI      the same hook script through Codex hooks (runtime/codexCli.ts).
 *   DSH            the runtime's own spill-policy plugin plus a read check on its `read` tool (runtime/acp.ts patch).
 *   Unify tools    read_file in runtime/batch.ts uses checkRead().
 *
 * Settings: features 'tools.readGuard' and 'tools.outputSpill' (unify/settings.ts, renderer/store/features.ts).
 * This module is pure Node (fs/path only, plus settings.ts) so the hook script can bundle it.
 */
import * as fs from 'fs';
import * as path from 'path';
import { getUnifyFeature, unifyHome } from '../unify/settings';

/** Whole-file reads above either limit are refused. */
export const READ_GUARD = {
  maxLines: 1000,
  maxBytes: 100_000,
  /** Files bigger than this are not opened to count lines; they are refused on size alone. */
  countLimitBytes: 50_000_000,
} as const;

/** Output above either limit is spilled; the agent keeps headLines + tailLines, each line cut to maxLineChars. */
export const OUTPUT_SPILL = {
  maxLines: 400,
  maxBytes: 30_000,
  headLines: 50,
  tailLines: 80,
  maxLineChars: 400,
  /** DSH's spill-policy budget, in estimated tokens (about the same size as maxBytes). */
  dshMaxInlineTokens: 8_000,
  /** Spill files older than this are deleted by pruneSpills(). */
  maxAgeMs: 24 * 60 * 60 * 1000,
} as const;

/** Extensions the native read tools render as images, PDFs or notebooks; the read guard leaves them alone. */
const NON_TEXT_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svgz', '.pdf', '.ipynb']);

export function readGuardEnabled(): boolean {
  return getUnifyFeature('tools.readGuard');
}

export function outputSpillEnabled(): boolean {
  return getUnifyFeature('tools.outputSpill');
}

/** Where spilled output is written: ~/.unify/spill (UNIFY_HOME moves it). Agents are given read access to it. */
export function spillDir(): string {
  return path.join(unifyHome(), 'spill');
}

// ---------------------------------------------------------------------------------------------
// Read guard
// ---------------------------------------------------------------------------------------------

/** The part of a file a read asks for. `ranged` is true when the call names any window (offset, limit or ranges). */
export interface ReadWindow {
  ranged: boolean;
}

export interface ReadVerdict {
  block: boolean;
  /** Set when block is true: the text the agent sees instead of the file. */
  message?: string;
  lines?: number;
  bytes?: number;
}

function looksBinary(buffer: Buffer): boolean {
  const sample = buffer.subarray(0, 8192);
  return sample.includes(0);
}

function countLines(buffer: Buffer): number {
  let lines = 0;
  for (let index = 0; index < buffer.length; index++) if (buffer[index] === 10) lines++;
  if (buffer.length && buffer[buffer.length - 1] !== 10) lines++;
  return lines;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${Math.round(bytes / 1000)} KB`;
}

/** The message a refused whole-file read returns. `display` is the path as the agent wrote it. */
export function readGuardMessage(display: string, lines: number | undefined, bytes: number): string {
  const size = lines === undefined ? formatBytes(bytes) : `${lines.toLocaleString('en-US')} lines, ${formatBytes(bytes)}`;
  return `Read guard: ${display} is too big to read whole (${size}). Search it for what you need first, then read only those parts: `
    + `pass offset and limit (at most ${READ_GUARD.maxLines} lines), or read_file ranges.`;
}

/**
 * Whether a read of `file` (absolute) should be refused. Never throws: a missing, unreadable or binary file passes, so
 * the read tool reports its own error. Respects the 'tools.readGuard' setting.
 */
export function checkRead(file: string, window: ReadWindow, display = file): ReadVerdict {
  if (window.ranged || !readGuardEnabled()) return { block: false };
  if (NON_TEXT_EXTENSIONS.has(path.extname(file).toLowerCase())) return { block: false };
  let bytes: number;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { block: false };
    bytes = stat.size;
  } catch {
    return { block: false };
  }
  if (bytes <= READ_GUARD.maxBytes && bytes < READ_GUARD.maxLines * 8) return { block: false, bytes };
  if (bytes > READ_GUARD.countLimitBytes) return { block: true, bytes, message: readGuardMessage(display, undefined, bytes) };
  let buffer: Buffer;
  try {
    buffer = fs.readFileSync(file);
  } catch {
    return { block: false };
  }
  if (looksBinary(buffer)) return { block: false, bytes };
  const lines = countLines(buffer);
  if (bytes <= READ_GUARD.maxBytes && lines <= READ_GUARD.maxLines) return { block: false, lines, bytes };
  return { block: true, lines, bytes, message: readGuardMessage(display, lines, bytes) };
}

/** A shell token without surrounding quotes. */
function unquote(token: string): string {
  return token.replace(/^(["'])(.*)\1$/, '$2');
}

/**
 * Files a shell command dumps whole: a lone `cat`, `type`, `more`, `Get-Content`/`gc` (without -TotalCount/-Head/-Tail/-First)
 * whose output is not piped or redirected onward. Conservative on purpose: anything else returns []. Paths are as written.
 */
export function shellWholeFileReads(command: string): string[] {
  const trimmed = command.trim().replace(/\s+2>&1$/, '');
  if (/[|;&<>`$()]/.test(trimmed)) return [];
  const tokens = trimmed.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  if (tokens.length < 2) return [];
  const head = tokens[0].toLowerCase();
  const rest = tokens.slice(1);
  if (head === 'cat' || head === 'type' || head === 'more') {
    if (rest.some(token => token.startsWith('-') || token.startsWith('/'))) {
      // `cat -n file` is still a whole read; `type /?` and unknown flags are not worth guessing.
      const files = rest.filter(token => !token.startsWith('-'));
      return head === 'cat' && files.length ? files.map(unquote) : [];
    }
    return rest.map(unquote);
  }
  if (head === 'get-content' || head === 'gc') {
    if (rest.some(token => /^-(TotalCount|Head|First|Tail|Last|ReadCount)$/i.test(token))) return [];
    const files: string[] = [];
    for (let index = 0; index < rest.length; index++) {
      const token = rest[index];
      if (/^-(Path|LiteralPath)$/i.test(token)) continue;
      if (/^-(Encoding|Delimiter)$/i.test(token)) {
        index++;
        continue;
      }
      if (token.startsWith('-')) continue;
      files.push(unquote(token));
    }
    return files;
  }
  return [];
}

// ---------------------------------------------------------------------------------------------
// Output spill
// ---------------------------------------------------------------------------------------------

export interface SpillResult {
  spilled: boolean;
  /** What the agent sees: the original text when not spilled, else head + notice + tail. */
  text: string;
  /** The saved full output, when spilled. */
  path?: string;
  lines: number;
  bytes: number;
}

function cutLine(line: string): string {
  return line.length > OUTPUT_SPILL.maxLineChars ? `${line.slice(0, OUTPUT_SPILL.maxLineChars)}… (${line.length - OUTPUT_SPILL.maxLineChars} more characters)` : line;
}

/** True when `text` is big enough to spill (either limit). */
export function shouldSpill(text: string): boolean {
  if (Buffer.byteLength(text, 'utf8') > OUTPUT_SPILL.maxBytes) return true;
  let lines = 1;
  for (let index = 0; index < text.length; index++) if (text.charCodeAt(index) === 10 && ++lines > OUTPUT_SPILL.maxLines) return true;
  return false;
}

/**
 * Spills `text` when it is too big: writes it whole to spillDir()/<time>-<label>.txt and returns the head, a notice
 * with the path and line count, and the tail. Below the limits, or when 'tools.outputSpill' is off, or if the file
 * cannot be written, returns the text unchanged with spilled false. `label` names the source (e.g. "bash").
 */
export function spillOutput(text: string, label: string, dir = spillDir()): SpillResult {
  const bytes = Buffer.byteLength(text, 'utf8');
  const allLines = text.split(/\r?\n/);
  if (!outputSpillEnabled() || !shouldSpill(text)) return { spilled: false, text, lines: allLines.length, bytes };
  const safeLabel = label.replace(/[^\w.-]+/g, '-').slice(0, 40) || 'output';
  const file = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}-${Math.random().toString(36).slice(2, 8)}-${safeLabel}.txt`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
  } catch {
    return { spilled: false, text, lines: allLines.length, bytes };
  }
  const head = allLines.slice(0, OUTPUT_SPILL.headLines).map(cutLine);
  const tailStart = Math.max(OUTPUT_SPILL.headLines, allLines.length - OUTPUT_SPILL.tailLines);
  const tail = allLines.slice(tailStart).map(cutLine);
  const omitted = tailStart - OUTPUT_SPILL.headLines;
  const shown = file.replace(/\\/g, '/');
  const notice = `[Output spill: ${allLines.length.toLocaleString('en-US')} lines (${formatBytes(bytes)}). Lines ${OUTPUT_SPILL.headLines + 1}-${tailStart} (${omitted.toLocaleString('en-US')} lines) `
    + `are left out here. The full output is saved at ${shown}: search it, or read it in ranges, instead of running the command again.]`;
  return { spilled: true, text: [...head, '', notice, '', ...tail].join('\n'), path: file, lines: allLines.length, bytes };
}

/** Deletes spill files older than OUTPUT_SPILL.maxAgeMs. Never throws. */
export function pruneSpills(dir = spillDir(), now = Date.now()): void {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      if (now - fs.statSync(file).mtimeMs > OUTPUT_SPILL.maxAgeMs) fs.rmSync(file, { force: true });
    } catch {
      // Another process may be removing it too.
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The hook process (Claude Code and Codex hooks)
// ---------------------------------------------------------------------------------------------

let hookRuntime: { nodePath: string; scriptPath: string } | undefined;

/** Called once by the host when Node is ready: the Node binary and dist/context-hook.js. */
export function setContextHookRuntime(runtime: { nodePath: string; scriptPath: string } | undefined): void {
  hookRuntime = runtime;
}

/**
 * The shell command a Claude Code or Codex hook runs, e.g. `"C:/…/node.exe" "C:/…/dist/context-hook.js" claude`.
 * Forward slashes and double quotes, so it works in bash, cmd and PowerShell. Undefined until setContextHookRuntime ran,
 * or when the route has nothing to hook: both guards off, except Claude Code on Windows, which always needs the hook for
 * long commands (longCommands.ts).
 */
export function contextHookCommand(route: 'claude' | 'codex'): string | undefined {
  const longCommands = route === 'claude' && process.platform === 'win32';
  if (!hookRuntime || (!longCommands && !readGuardEnabled() && !outputSpillEnabled())) return undefined;
  const quote = (value: string) => `"${value.replace(/\\/g, '/')}"`;
  // Codex on Windows runs hook commands through PowerShell, where a leading quoted path needs the call operator.
  const call = route === 'codex' && process.platform === 'win32' ? '& ' : '';
  return `${call}${quote(hookRuntime.nodePath)} ${quote(hookRuntime.scriptPath)} ${route}`;
}
