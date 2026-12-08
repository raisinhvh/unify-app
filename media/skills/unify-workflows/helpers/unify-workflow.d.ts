/**
 * Type definitions for the Unify Workflows Node helper.
 *
 * The element shapes mirror src/engine/workflows/types.ts (`WorkflowElementInput`).
 */

export type WorkflowItemState = 'pending' | 'active' | 'done' | 'failed' | 'skipped' | 'cancelled';
export type WorkflowTone = 'info' | 'success' | 'warning' | 'error' | 'waiting';
export type WorkflowStatTone = 'ok' | 'error' | 'neutral';
export type WorkflowCandidateState = 'running' | 'candidate' | 'best' | 'rejected';
export type WorkflowCompareMode = 'slider' | 'side';

export interface WorkflowStep {
  label: string;
  state: WorkflowItemState;
  detail?: string;
  children?: WorkflowSubStep[];
}

export interface WorkflowSubStep {
  label: string;
  state: WorkflowItemState;
  detail?: string;
}

export interface WorkflowProgressSegment {
  label: string;
  state: WorkflowItemState;
}

export interface WorkflowStat {
  label: string;
  value: string;
  delta?: string;
  tone?: WorkflowStatTone;
  trend?: number[];
}

export interface WorkflowQueueItem {
  name: string;
  state: WorkflowItemState;
  value?: string;
  progress?: number;
}

export interface WorkflowChartSeries {
  name: string;
  points: number[];
}

export interface WorkflowGalleryItem {
  src: string;
  caption?: string;
}

export interface WorkflowCandidateItem {
  src: string;
  score?: string;
  state: WorkflowCandidateState;
}

export interface WorkflowTableStateCell {
  text: string;
  state?: WorkflowItemState;
}

export type WorkflowTableCell = string | WorkflowTableStateCell;

export interface WorkflowPropertyItem {
  key: string;
  value: string;
  copy?: boolean;
}

export interface WorkflowFileItem {
  path: string;
  size?: number;
}

/** An element a script sends; file fields are paths, absolute or relative to cwd. */
export type WorkflowElementInput =
  | { type: 'steps'; items: WorkflowStep[] }
  | {
      type: 'progress';
      label: string;
      value?: number;
      max?: number;
      segments?: WorkflowProgressSegment[];
      rate?: string;
      eta?: string;
    }
  | { type: 'text'; text: string }
  | { type: 'preview'; src: string; caption?: string; meta?: string; live?: boolean; liveLabel?: string }
  | { type: 'gallery'; items: WorkflowGalleryItem[] }
  | { type: 'candidates'; label?: string; items: WorkflowCandidateItem[] }
  | {
      type: 'compare';
      before: string;
      after: string;
      mode?: WorkflowCompareMode;
      beforeLabel?: string;
      afterLabel?: string;
      caption?: string;
    }
  | { type: 'stats'; items: WorkflowStat[] }
  | { type: 'items'; summary?: string; done?: number; total?: number; items: WorkflowQueueItem[] }
  | { type: 'chart'; label?: string; unit?: string; series: WorkflowChartSeries[]; target?: number; value?: string }
  | { type: 'notice'; tone: WorkflowTone; text: string; until?: number }
  | { type: 'table'; columns: string[]; rows: WorkflowTableCell[][] }
  | { type: 'properties'; items: WorkflowPropertyItem[] }
  | {
      type: 'code';
      path?: string;
      language?: string;
      text: string;
      diff?: boolean;
      additions?: number;
      deletions?: number;
    }
  | { type: 'files'; items: WorkflowFileItem[] }
  | {
      type: 'row';
      items: [
        Extract<WorkflowElementInput, { type: 'preview' | 'compare' | 'chart' | 'stats' | 'notice' | 'text' | 'properties' | 'files' }>,
        Extract<WorkflowElementInput, { type: 'preview' | 'compare' | 'chart' | 'stats' | 'notice' | 'text' | 'properties' | 'files' }>,
      ];
    };

export type WorkflowOutputs = Record<string, unknown>;

/** Validated inputs from `UNIFY_WORKFLOW_INPUTS`. */
export declare function inputs<T extends WorkflowOutputs = WorkflowOutputs>(): T;

/** Absolute run output folder (`UNIFY_WORKFLOW_RUN_DIR`). */
export declare function runDir(): string;

/** Absolute workflow folder (`UNIFY_WORKFLOW_DIR`). */
export declare function workflowDir(): string;

/** Create or replace an element. Bad input is ignored rather than thrown. */
export declare function set(id: string, element: WorkflowElementInput): void;

/** Remove an element by id. */
export declare function remove(id: string): void;

/** Hide the auto Log on the card. */
export declare function hideLog(): void;

/** Show the auto Log on the card. */
export declare function showLog(): void;

/** Flush queued elements immediately. */
export declare function flush(): void;

/** Flush queued elements, then report the final result for the calling agent. */
export declare function result(ok: boolean, summary: string, outputs?: WorkflowOutputs): void;

export declare class Steps {
  constructor(id: string, labels: string[]);
  start(index: number): void;
  done(index: number, detail?: string): void;
  fail(index: number, detail?: string): void;
  skip(index: number): void;
  /** Child steps shown under item `index`; one level only. */
  sub(index: number, labels: string[]): Steps;
}

export declare class Progress {
  /** Pass an array as `max` for a segmented bar with those stage labels. */
  constructor(id: string, label: string, max?: number | string[]);
  update(value: number, rate?: string, eta?: string): void;
  stage(index: number): void;
}

export declare class Items {
  constructor(id: string, names?: string[]);
  add(name: string): void;
  start(name: string): void;
  progress(name: string, value: number): void;
  done(name: string, value?: string | number): void;
  fail(name: string, value?: string | number): void;
}

export declare class Chart {
  constructor(id: string, label: string, seriesNames: string[], unit?: string, target?: number);
  add(series: string | number, y: number): void;
}

export declare function text(id: string, value: string): void;
export declare function preview(
  id: string,
  src: string,
  caption?: string,
  meta?: string,
  live?: boolean,
  liveLabel?: string,
): void;
export declare function gallery(id: string, srcs: string[], captions?: string[]): void;
export declare function candidates(
  id: string,
  entries: (string | Partial<WorkflowCandidateItem> & { src: string })[],
  label?: string,
): void;
export declare function compare(
  id: string,
  before: string,
  after: string,
  mode?: WorkflowCompareMode,
  beforeLabel?: string,
  afterLabel?: string,
  caption?: string,
): void;
export declare function stats(id: string, entries: WorkflowStat[] | Record<string, string | number>): void;
export declare function notice(id: string, tone: WorkflowTone, text: string, until?: number): void;
export declare function table(id: string, columns: string[], rows: WorkflowTableCell[][]): void;
export declare function properties(
  id: string,
  entries: WorkflowPropertyItem[] | Record<string, string | number>,
): void;
export declare function code(
  id: string,
  text: string,
  path?: string,
  language?: string,
  diff?: boolean,
  additions?: number,
  deletions?: number,
): void;
export declare function files(id: string, entries: (string | WorkflowFileItem)[]): void;
export declare function row(id: string, left: WorkflowElementInput, right: WorkflowElementInput): void;
