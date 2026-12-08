/**
 * Workflows: shared contract between the engine runner, the per-runtime script helpers, the chat card and the
 * Workflows screen. Spec and rules: docs/contracts/workflows.md. Types only (plus a few constants), no node imports,
 * so the renderer can `import type` from here through `@engine/workflows/types`.
 */
import type { SidebarMedia } from '../sidebar/view';

/* ---------------------------------------------------------------------------------------------------------------
 * workflow.json (one per workflow folder)
 */

export type WorkflowRuntime = 'python' | 'node' | 'bash' | 'powershell' | 'luau';

export type WorkflowInputType = 'string' | 'path' | 'number' | 'integer' | 'boolean' | 'enum';

export interface WorkflowInput {
  type: WorkflowInputType;
  description?: string;
  /** Missing default and `required: true` means the caller must pass it. */
  default?: string | number | boolean;
  required?: boolean;
  /** For `enum`: the allowed values. */
  options?: string[];
}

export interface WorkflowManifest {
  /** Kebab-case, equal to the folder name. */
  name: string;
  description: string;
  runtime: WorkflowRuntime;
  /** Script file relative to the workflow folder, e.g. "main.py". */
  entry: string;
  inputs?: Record<string, WorkflowInput>;
  /** The plan shown as pending steps before the script reports any. */
  steps?: string[];
  /** Toolpack the workflow expects to be connected (informational). */
  toolpack?: string;
  /** Bumped by whoever edits the workflow; informational. */
  version?: number;
  /** Hard stop. Default 60. */
  timeoutMinutes?: number;
}

export type WorkflowScope = 'global' | 'project';

/* ---------------------------------------------------------------------------------------------------------------
 * Card elements. A script sets elements by id; the card shows them in first-set order, then the auto Log, then
 * the actions (derived from run state, not set by scripts). File fields are paths in the script's message
 * (`WorkflowSource`); the engine replaces them with media items (`SidebarMedia`) before the card reaches the UI.
 */

/** In a script line: a path, absolute or relative to the run's cwd. On the card: the stored media item. */
export type WorkflowSource = string;

export type WorkflowItemState = 'pending' | 'active' | 'done' | 'failed' | 'skipped' | 'cancelled';

export type WorkflowTone = 'info' | 'success' | 'warning' | 'error' | 'waiting';

export interface WorkflowStep {
  label: string;
  state: WorkflowItemState;
  /** Right slot: duration, "exit 1", "skipped". */
  detail?: string;
  /** One level of sub-steps, shown indented under the step. */
  children?: Omit<WorkflowStep, 'children'>[];
}

export interface WorkflowStat {
  label: string;
  value: string;
  /** e.g. "-12%"; coloured by `tone`. */
  delta?: string;
  tone?: 'ok' | 'error' | 'neutral';
  /** Sparkline values, oldest first (last 40 kept). */
  trend?: number[];
}

export interface WorkflowQueueItem {
  name: string;
  state: WorkflowItemState;
  /** Right slot: size, time, "%". */
  value?: string;
  /** 0..1, shown as a mini bar while active. */
  progress?: number;
}

export interface WorkflowChartSeries {
  name: string;
  /** y values at x = 0, 1, 2... (last 200 kept). */
  points: number[];
}

/** Elements as a script sends them (S = path) or the card holds them (S = SidebarMedia). */
export type WorkflowElementOf<S> =
  | { type: 'steps'; items: WorkflowStep[] }
  /** No `value` = indeterminate. `segments` = staged bar. `rate`/`eta` are shown as meta text. */
  | { type: 'progress'; label: string; value?: number; max?: number; segments?: { label: string; state: WorkflowItemState }[]; rate?: string; eta?: string }
  | { type: 'text'; text: string }
  /** `media` is image, video or audio, from the file's type. `live` adds the Live chip with `liveLabel`. */
  | { type: 'preview'; src: S; caption?: string; meta?: string; live?: boolean; liveLabel?: string }
  | { type: 'gallery'; items: { src: S; caption?: string }[] }
  | { type: 'candidates'; label?: string; items: { src: S; score?: string; state: 'running' | 'candidate' | 'best' | 'rejected' }[] }
  | { type: 'compare'; before: S; after: S; mode?: 'slider' | 'side'; beforeLabel?: string; afterLabel?: string; caption?: string }
  | { type: 'stats'; items: WorkflowStat[] }
  | { type: 'items'; summary?: string; done?: number; total?: number; items: WorkflowQueueItem[] }
  | { type: 'chart'; label?: string; unit?: string; series: WorkflowChartSeries[]; target?: number; value?: string }
  /** `until` (epoch ms) shows a countdown, mainly for `waiting`. */
  | { type: 'notice'; tone: WorkflowTone; text: string; until?: number }
  | { type: 'table'; columns: string[]; rows: (string | { text: string; state?: WorkflowItemState })[][] }
  | { type: 'properties'; items: { key: string; value: string; copy?: boolean }[] }
  | { type: 'code'; path?: string; language?: string; text: string; diff?: boolean; additions?: number; deletions?: number }
  /** Paths; the engine fills sizes. */
  | { type: 'files'; items: { path: string; size?: number }[] }
  /** Two-up. Only preview, compare, chart, stats, notice, text, properties or files. */
  | { type: 'row'; items: [WorkflowElementOf<S>, WorkflowElementOf<S>] };

export type WorkflowElementInput = WorkflowElementOf<WorkflowSource>;
export type WorkflowElement = WorkflowElementOf<SidebarMedia>;
export type WorkflowElementType = WorkflowElement['type'];

export const ROW_ELEMENT_TYPES: readonly WorkflowElementType[] = ['preview', 'compare', 'chart', 'stats', 'notice', 'text', 'properties', 'files'];

/** Limits the engine enforces before posting (extra items are dropped, the renderer then only truncates text). */
export const WORKFLOW_LIMITS = {
  elements: 24,
  galleryItems: 4,
  candidateItems: 4,
  statItems: 4,
  steps: 20,
  subSteps: 12,
  /** Items keeps the most relevant: active, failed, then most recent. */
  queueItems: 200,
  tableRows: 50,
  tableColumns: 4,
  propertyItems: 12,
  codeLines: 40,
  chartSeries: 3,
  chartPoints: 200,
  trendPoints: 40,
  logLines: 200,
  fileItems: 50,
  textChars: 2000,
} as const;

/* ---------------------------------------------------------------------------------------------------------------
 * Script -> engine line protocol. One JSON object per stdout line, prefixed with WORKFLOW_LINE_PREFIX.
 * Every other stdout/stderr line goes to the auto Log (stderr lines marked as errors).
 */

export const WORKFLOW_LINE_PREFIX = '::unify::';

export type WorkflowScriptMessage =
  /** Create or replace an element. */
  | { op: 'set'; id: string; element: WorkflowElementInput }
  | { op: 'remove'; id: string }
  /** Hide or show the auto Log (default shown, collapsed). */
  | { op: 'log'; hidden: boolean }
  /** Final result for the calling agent. Without it, exit code 0 = done, anything else = failed. */
  | { op: 'result'; ok: boolean; summary: string; outputs?: Record<string, unknown> };

/* ---------------------------------------------------------------------------------------------------------------
 * Run snapshot (engine -> UI) and the timeline item
 */

export type WorkflowRunState = 'running' | 'done' | 'failed' | 'cancelled';

export interface WorkflowLogLine {
  text: string;
  error?: boolean;
}

export interface WorkflowRun {
  runId: string;
  /** Manifest name. */
  name: string;
  /** Absolute workflow folder. */
  path: string;
  scope: WorkflowScope;
  state: WorkflowRunState;
  startedAt: number;
  endedAt?: number;
  /** Who started it: "Main", a subagent label, or "You" (Re-run). */
  startedBy: string;
  /** Ordered by first `set`. */
  elements: { id: string; element: WorkflowElement }[];
  /** Last WORKFLOW_LIMITS.logLines lines; `logTotal` counts all. */
  log: WorkflowLogLine[];
  logTotal: number;
  logHidden?: boolean;
  /** Absolute folder outputs are written to (Open folder). */
  runDir: string;
  exitCode?: number;
  /** From the result message, or the last stderr line when it failed. */
  summary?: string;
}

/* ---------------------------------------------------------------------------------------------------------------
 * Agent tool
 */

export const RUN_WORKFLOW = 'run_workflow';
export const CANCEL_WORKFLOW = 'cancel_workflow';
export const WAIT_WORKFLOWS = 'wait_for_workflows';

export interface RunWorkflowArgs {
  /** Workflow folder: absolute, or relative to the working copy. */
  path: string;
  inputs?: Record<string, unknown>;
  /** Return the run id at once; the result arrives as a message on the agent's next turn. */
  background?: boolean;
}

/* ---------------------------------------------------------------------------------------------------------------
 * Workflows screen requests (through handleUnifyRequest, like Knowledge). Every request may carry `project`.
 */

export interface WorkflowSummary {
  /** `${scope}:${relative folder under the scope's workflows root}`, e.g. "global:blender/render-turntable". */
  id: string;
  scope: WorkflowScope;
  /** Topic folders between the root and the workflow folder, e.g. ["blender"]. */
  topic: string[];
  path: string;
  manifest?: WorkflowManifest;
  /** Set when workflow.json is missing or invalid; the folder is still listed. */
  error?: string;
  files: string[];
  createdAt?: number;
  updatedAt?: number;
}

export interface WorkflowRunRecord {
  runId: string;
  workflowId: string;
  chatId?: string;
  state: WorkflowRunState;
  startedAt: number;
  endedAt?: number;
  startedBy: string;
  summary?: string;
}

/**
 * `project` is the folder picked on the Workflows screen for "Project" scope; without one (or when it no longer
 * exists) the engine uses the open workspace.
 */
export type WorkflowRequest =
  | { type: 'workflowList'; project?: string }
  | { type: 'readWorkflowFile'; requestId: string; id: string; file: string; project?: string }
  | { type: 'saveWorkflowFile'; requestId: string; id: string; file: string; content: string; project?: string }
  | { type: 'createWorkflow'; requestId: string; scope: WorkflowScope; topic: string[]; name: string; runtime: WorkflowRuntime; project?: string }
  | { type: 'removeWorkflow'; requestId: string; id: string; project?: string }
  | { type: 'workflowRuns'; requestId: string; id: string; limit?: number; project?: string }
  /** Run button: hands the workflow to the agent of `chatId` (or a new chat) as a prompt. */
  | { type: 'askAgentToRunWorkflow'; id: string; chatId?: string; project?: string }
  /** Card actions. Re-run is the user acting: it needs no approval unless the files changed since that run. */
  | { type: 'cancelWorkflowRun'; runId: string }
  | { type: 'rerunWorkflow'; runId: string; chatId: string }
  | { type: 'openWorkflowRunFolder'; runId: string };

export type WorkflowReply =
  | { type: 'workflowState'; project?: string; roots: { scope: WorkflowScope; path: string }[]; items: WorkflowSummary[] }
  | { type: 'workflowFileContent'; requestId: string; id: string; file: string; content: string }
  | { type: 'workflowSaved'; requestId: string; item: WorkflowSummary }
  | { type: 'workflowRemoved'; requestId: string; id: string }
  | { type: 'workflowRunList'; requestId: string; id: string; runs: WorkflowRunRecord[] }
  | { type: 'workflowError'; requestId: string; message: string };
