/**
 * Automatic checks: commands Unify runs itself when an agent's turn ends and matching files changed. A pass stays
 * quiet; a failure goes back to the agent to fix before the user is told the turn is done. Shared contract of the
 * engine (src/engine/checks, host/checks.ts) and the Checks screen (renderer/screens/checks). Keep free of runtime
 * imports besides constants.
 *
 * Files: one JSON file per check, `<root>/<slug>.json` holding a CheckDefinition.
 *   project  <project>/.unify/checks/
 *   global   <unify home>/checks/        runs in every project whose changed files match
 *
 * Loop rules (what keeps an agent from prompting itself forever):
 * - Per user message a check may send the agent back at most `maxFixes` times (default CHECK_LIMITS.maxFixes).
 * - The same failure right after a fix attempt means the fix did nothing: stop at once.
 * - A failure Unify already stopped on is remembered. Later turns that end in the same failure do not prompt the agent
 *   again; a different failure, a pass, or the user's Run / Resume starts fresh.
 * - A check stopped on CHECK_LIMITS.pauseAfter user messages in a row pauses itself until it passes a manual run or is resumed.
 * - The agent can skip a check with a reason (this turn, or this chat). Every skip is recorded and shown to the user.
 */

export const CHECKS_TOOL = 'automatic_checks';

export const CHECK_LIMITS = {
  /** Default times one check may send the agent back per user message. */
  maxFixes: 2,
  /** Most a definition may ask for. */
  maxFixesCap: 5,
  pauseAfter: 3,
  timeoutSeconds: 300,
  timeoutSecondsCap: 1800,
  /** Characters of output (the end) kept per run. */
  output: 6000,
  /** Runs kept per check. */
  history: 50,
} as const;

export type CheckScope = 'project' | 'global';

/** The JSON file. Unknown keys are kept when Unify rewrites it. */
export interface CheckDefinition {
  name: string;
  /** What it protects against, one plain sentence for the user. */
  description?: string;
  /** Globs of changed files that trigger it, relative to the project, forward slashes ("src/**\/*.luau"). At least one. */
  when: string[];
  /** Globs that never trigger it. */
  ignore?: string[];
  /**
   * Shell command; exit code 0 passes. `{files}` becomes the changed files that matched (quoted, deleted ones left
   * out). UNIFY_CHANGED_FILES names a text file listing them, one per line.
   */
  command: string;
  /** Folder to run in, relative to the project. Default: the project. */
  cwd?: string;
  timeoutSeconds?: number;
  maxFixes?: number;
  /** false turns it off. Default true. */
  enabled?: boolean;
}

/**
 * passed / failed    the last finished run
 * idle               never ran
 * running            running now in some chat, or from the screen
 * paused             stopped itself after repeating failures (see loop rules)
 * off                enabled: false
 * needsApproval      written or changed outside Unify (e.g. came with a cloned project); never runs until allowed
 * invalid            the file cannot be read; `error` says why
 */
export type CheckState = 'passed' | 'failed' | 'idle' | 'running' | 'paused' | 'off' | 'needsApproval' | 'invalid';

/** `fixed`: this run passed after the agent was sent back. `skipped`: an agent skipped it (`reason`). */
export type CheckOutcome = 'passed' | 'fixed' | 'failed' | 'timedOut' | 'cancelled' | 'skipped';

export interface CheckRunRecord {
  id: string;
  checkId: string;
  outcome: CheckOutcome;
  startedAt: number;
  endedAt: number;
  /** The chat whose turn triggered it; none for a run from the Checks screen. */
  chatId?: string;
  chatName?: string;
  /** Matched files, at most 50. */
  files: string[];
  /** 0 for the first run after a user message, then 1, 2... after each fix attempt. */
  attempt: number;
  exitCode?: number | null;
  output?: string;
  /** Why an agent skipped it, in its words. */
  reason?: string;
  /** Set on a failure where Unify stopped sending the agent back. */
  stopped?: 'maxFixes' | 'sameFailure' | 'knownFailure';
}

export interface CheckSummary {
  /** `${scope}:${slug}`, e.g. "project:selene". */
  id: string;
  scope: CheckScope;
  /** Absolute path of the JSON file. */
  path: string;
  /** Missing only when `state` is invalid. */
  definition?: CheckDefinition;
  state: CheckState;
  error?: string;
  /** Agent label that wrote it ("Kernel"), or "You". Unknown for files from elsewhere. */
  createdBy?: string;
  updatedAt?: number;
  lastRun?: CheckRunRecord;
  /** Finished runs by outcome over the kept history. */
  counts: { passed: number; fixed: number; failed: number; skipped: number };
  /** Chats where an agent skips it for the rest of the chat. */
  skippedChats: { chatId: string; chatName: string; reason: string }[];
}

/** Checks screen requests. `project` is the picked folder; without one the engine uses the open workspace. */
export type CheckRequest =
  | { type: 'checkList'; project?: string }
  | { type: 'checkRuns'; requestId: string; id: string; project?: string }
  /** Creates (no `id`) or replaces a check. Saving here is the user allowing it. */
  | { type: 'saveCheck'; requestId: string; id?: string; scope: CheckScope; definition: CheckDefinition; project?: string }
  | { type: 'removeCheck'; requestId: string; id: string; project?: string }
  | { type: 'setCheckEnabled'; id: string; enabled: boolean; project?: string }
  /** Allows a needsApproval check as it is on disk now. */
  | { type: 'approveCheck'; id: string; project?: string }
  /** Lifts a pause and forgets the remembered failure. */
  | { type: 'resumeCheck'; id: string; project?: string }
  /** Ends an agent's skip for one chat. */
  | { type: 'unskipCheck'; id: string; chatId: string; project?: string }
  /** Runs it now over every project file it matches; never prompts an agent. Refused while needsApproval. */
  | { type: 'runCheck'; id: string; project?: string }
  | { type: 'cancelCheck'; id: string; project?: string };

/** `checkState` answers checkList and is also pushed after every change and when a run starts or ends. */
export type CheckReply =
  | { type: 'checkState'; project?: string; items: CheckSummary[] }
  | { type: 'checkRunList'; requestId: string; id: string; runs: CheckRunRecord[] }
  | { type: 'checkSaved'; requestId: string; item: CheckSummary }
  | { type: 'checkRemoved'; requestId: string; id: string }
  | { type: 'checkError'; requestId?: string; message: string };
