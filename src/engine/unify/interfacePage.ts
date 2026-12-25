/**
 * Interface pages (docs/contracts/interface-pages.md, "Pages"): the types of filters, data sources and blocks, and the
 * small rules about them that the engine and the renderer both need. Pure: no node imports, because the renderer
 * bundles it.
 */

export type PageScalar = string | number | boolean | null;

/** Columns of the block grid. A block's `layout.x` and `layout.w` count these. */
export const PAGE_COLUMNS = 12;
/** Height of one layout row and the gap between blocks, in px at text scale 1. A block of `h` rows is h * ROW + (h - 1) * GAP. */
export const PAGE_ROW = 32;
export const PAGE_GAP = 12;
export const MAX_FILTERS = 8;
export const MAX_SOURCES = 12;
export const MAX_BLOCKS = 40;
/** Shortest automatic refresh of a workflow source, in minutes. */
export const MIN_REFRESH_MINUTES = 5;
/** Largest saved result of one workflow source. */
export const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
export const MAX_TABLE_ROWS = 1000;

export const BLOCK_TYPES = ['controls', 'text', 'stats', 'chart', 'table', 'grid', 'custom'] as const;
export type BlockType = typeof BLOCK_TYPES[number];
export const CHART_KINDS = ['line', 'bar', 'funnel', 'scatter'] as const;
export type ChartKind = typeof CHART_KINDS[number];
export const VALUE_FORMATS = ['number', 'compact', 'percent', 'duration', 'date', 'text'] as const;
export type ValueFormat = typeof VALUE_FORMATS[number];

/* ---------- Filters ---------- */

export interface PageOption {
  value: string;
  label: string;
}

/** `value` is `"<n>d"` (the last n whole UTC days) or `"YYYY-MM-DD..YYYY-MM-DD"` (both days included). */
export interface DateRangeFilter {
  id: string;
  type: 'dateRange';
  label: string;
  /** Presets offered, in days. */
  options: number[];
  /** The value a page starts with. */
  value: string;
}

export interface SelectFilter {
  id: string;
  type: 'select';
  label: string;
  options: PageOption[];
  value: string;
}

export type PageFilter = DateRangeFilter | SelectFilter;
export type FilterValues = Record<string, string>;

/* ---------- Data sources ---------- */

/** Runs a workflow; its data is the workflow's `outputs`. */
export interface WorkflowSource {
  id: string;
  type: 'workflow';
  label?: string;
  /** What run_workflow's `path` accepts: a workflow name or a folder. */
  workflow: string;
  /** May hold `{{filterId}}` placeholders, see fillInputs. */
  inputs: Record<string, unknown>;
  /** open: also runs when the page opens and the saved result is missing or older than `every` (or 1 hour). */
  refresh: 'manual' | 'open';
  /** Minutes between automatic runs while the page is visible. */
  every?: number;
}

/** One column of a table source that shows (and can edit) a field of the data file. */
export interface TableFieldColumn {
  id: string;
  /** Dotted path inside a row, e.g. `DamageMultipliers.Infantry`. */
  field: string;
  label: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  digits?: number;
  readOnly?: boolean;
  /** Columns with the same group sit under one heading. */
  group?: string;
}

/** A column calculated from the others with the expression language. Never written to the file. */
export interface TableFormulaColumn {
  id: string;
  formula: string;
  label: string;
  unit?: string;
  digits?: number;
  group?: string;
}

export type TableColumn = TableFieldColumn | TableFormulaColumn;

/** Reads a table out of one of the project's own data files; a grid block edits it. */
export interface TableSource {
  id: string;
  type: 'table';
  label?: string;
  /** Relative to the project, forward slashes; .luau, .lua or .json. */
  file: string;
  /** Where the table is in the file, e.g. `Cards` or `Config.Units`. Empty: the returned table (Luau) or the root (JSON). */
  path: string;
  /** Expression per row; rows where it is false are left out. */
  where?: string;
  /** Absent: every plain field found in the rows, in order of first appearance. */
  columns?: TableColumn[];
}

export type PageSource = WorkflowSource | TableSource;

export function isFormulaColumn(column: TableColumn): column is TableFormulaColumn {
  return 'formula' in column;
}

/* ---------- Table contents (read by src/engine/unify/tableSource.ts) ---------- */

export interface TableCell {
  value: PageScalar;
  /** Only plain numbers, strings and booleans written in the file can be edited. */
  editable: boolean;
  /** The source text of a value that is calculated in code. `value` is null then, or the result when the text is plain arithmetic like `1 / 6`. */
  raw?: string;
  /** The comment behind the value in the file. */
  note?: string;
  /** 1-based line of the value. */
  line: number;
}

export interface TableRow {
  /** The entry's key in the file; a 1-based index for lists. */
  key: string;
  line: number;
  /** By dotted field path. A field the entry does not have is absent. */
  cells: Record<string, TableCell>;
}

/** One edit of a table cell. `from` is the value the user saw; a file that says something else is a conflict. */
export interface TableEdit {
  row: string;
  field: string;
  from: PageScalar;
  to: PageScalar;
}

export interface TableConflict extends TableEdit {
  /** What the file says now; null when the cell or row is gone. */
  current: PageScalar;
  reason: 'changed' | 'missing' | 'readonly';
}

/* ---------- Blocks ---------- */

/** In grid units. Without `h` a controls, text or stats block is as tall as its content. */
export interface BlockLayout {
  x: number;
  y: number;
  w: number;
  h?: number;
}

export interface BlockFormat {
  /** percent takes 12.5 for 12.5%; duration takes seconds; date takes ISO text or milliseconds. */
  format?: ValueFormat;
  digits?: number;
  /** Text behind the number, e.g. "s". */
  unit?: string;
  /** Text before the number, e.g. "$". */
  prefix?: string;
}

interface BlockBase {
  id: string;
  title?: string;
  /** Absent: placed after the other blocks, full width or half width by type (see DEFAULT_SIZES). */
  layout?: BlockLayout;
}

export interface ControlsBlock extends BlockBase {
  type: 'controls';
  /** Control ids to show. Absent: every control no other block shows. */
  controls?: string[];
}

export interface TextBlock extends BlockBase {
  type: 'text';
  /** Markdown. */
  text: string;
}

export interface StatItem extends BlockFormat {
  label: string;
  /** Expression. */
  value: string;
  /** Expression for a percentage change, e.g. `(last(dau) / first(dau) - 1) * 100`. */
  delta?: string;
  /** Which direction of `delta` is good. Absent: the change is shown without judging it. */
  goodWhen?: 'up' | 'down';
  /** Expression for a list of numbers, drawn as a small line. */
  trend?: string;
}

export interface StatsBlock extends BlockBase {
  type: 'stats';
  items: StatItem[];
}

export interface ChartSeries {
  label: string;
  /** Expression per row. */
  y: string;
}

export interface ChartBlock extends BlockBase, BlockFormat {
  type: 'chart';
  chart: ChartKind;
  /** Expression for the rows. */
  rows: string;
  /** Expression per row: the date, category, funnel step or (scatter) number on the horizontal axis. */
  x: string;
  series: ChartSeries[];
  /** scatter: expression per row naming the point. */
  label?: string;
  /** scatter: expression per row; points with the same value share a colour. */
  group?: string;
  /** Expression per row to sort by; `-Cost` sorts high to low. */
  sort?: string;
  limit?: number;
  /** bar: stack the series instead of placing them side by side. */
  stacked?: boolean;
  /** Expression for one number, drawn as a reference line. */
  target?: string;
  xLabel?: string;
  yLabel?: string;
}

export interface TableBlockColumn extends BlockFormat {
  label: string;
  /** Expression per row. */
  value: string;
  /** Draw a bar behind the number, relative to the column's largest value. */
  bar?: boolean;
}

export interface TableBlock extends BlockBase {
  type: 'table';
  rows: string;
  columns: TableBlockColumn[];
  sort?: string;
  limit?: number;
}

export interface GridBlock extends BlockBase {
  type: 'grid';
  /** Id of a table source. */
  source: string;
  /** Column ids to show, in order. Absent: all. */
  columns?: string[];
  /** Expression per row; rows with the same value sit under one heading. */
  groupBy?: string;
  /** Column id of the row's name; it stays in place while the rest scrolls. Absent: the row key. */
  nameColumn?: string;
}

/** An HTML file written by an agent, shown in a sandbox with the page's data. */
export interface CustomBlock extends BlockBase {
  type: 'custom';
  /** File name inside `.unify/interfaces/`, e.g. `army-map.html`. */
  file: string;
}

export type PageBlock = ControlsBlock | TextBlock | StatsBlock | ChartBlock | TableBlock | GridBlock | CustomBlock;

export interface InterfacePage {
  filters: PageFilter[];
  sources: PageSource[];
  blocks: PageBlock[];
}

/** Size of a block with no `layout`, and the smallest it can be resized to. No `h`: as tall as its content. */
export const DEFAULT_SIZES: Record<BlockType, { w: number; h?: number; minW: number; minH: number }> = {
  controls: { w: 12, minW: 3, minH: 2 },
  text: { w: 12, minW: 2, minH: 1 },
  stats: { w: 12, minW: 2, minH: 2 },
  chart: { w: 6, h: 7, minW: 3, minH: 4 },
  table: { w: 6, h: 7, minW: 3, minH: 3 },
  grid: { w: 12, h: 12, minW: 4, minH: 4 },
  custom: { w: 6, h: 7, minW: 2, minH: 2 },
};

/* ---------- Live state of one source ---------- */

/** Shown in the page when a workflow has to be allowed before its first run (its hash is not trusted yet). */
export interface SourceApproval {
  name: string;
  /** The command that will run. */
  command: string;
  /** Absolute folder of the workflow. */
  path: string;
  hash: string;
}

/** `data`, `rows` and `fetchedAt` left out of an update mean "as before", so a refresh never blanks the page. */
export interface PageSourceState {
  sourceId: string;
  state: 'idle' | 'running' | 'approval' | 'error';
  /** Workflow source: the outputs of the last good run. */
  data?: unknown;
  /** Table source: the file's rows, before `where` and calculated columns. */
  rows?: TableRow[];
  /** When `data` or `rows` were read (ms). */
  fetchedAt?: number;
  /** Filter values the data was fetched with. */
  filters?: FilterValues;
  /** What the running workflow is doing. */
  progress?: string;
  error?: string;
  approval?: SourceApproval;
}

/* ---------- Filter rules ---------- */

const DAY = 86_400_000;
const placeholder = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)(?:\.(days|start|end|last))?\s*\}\}/g;

export interface ResolvedRange {
  days: number;
  /** First day, YYYY-MM-DD (UTC). */
  start: string;
  /** Day after the last one. */
  end: string;
  /** Last day included. */
  last: string;
}

function isoDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

/** Undefined when the text is not a range. The last n days end before today, because today is not complete yet. */
export function resolveRange(value: string, now: number = Date.now()): ResolvedRange | undefined {
  const preset = /^(\d{1,4})d$/.exec(value);
  if (preset) {
    const days = Number(preset[1]);
    if (days < 1) {
      return undefined;
    }
    const end = Math.floor(now / DAY) * DAY;
    return {
      days,
      start: isoDay(end - days * DAY),
      end: isoDay(end),
      last: isoDay(end - DAY),
    };
  }
  const custom = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(value);
  if (!custom) {
    return undefined;
  }
  const start = Date.parse(`${custom[1]}T00:00:00Z`);
  const last = Date.parse(`${custom[2]}T00:00:00Z`);
  const readsBack = Number.isFinite(start) && Number.isFinite(last) && isoDay(start) === custom[1] && isoDay(last) === custom[2];
  if (!readsBack || last < start) {
    return undefined;
  }
  return {
    days: Math.round((last - start) / DAY) + 1,
    start: custom[1],
    end: isoDay(last + DAY),
    last: custom[2],
  };
}

export function isFilterValue(filter: PageFilter, value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  if (filter.type === 'dateRange') {
    return resolveRange(value) !== undefined;
  }
  return filter.options.some(option => option.value === value);
}

/** Every filter's value: the given one when it is valid, else the filter's own. */
export function filterValues(filters: readonly PageFilter[], values: Readonly<Record<string, unknown>> = {}): FilterValues {
  return Object.fromEntries(filters.map(filter => {
    const value = Object.hasOwn(values, filter.id) ? values[filter.id] : undefined;
    return [filter.id, isFilterValue(filter, value) ? value : filter.value];
  }));
}

function eachString(value: unknown, visit: (text: string) => void): void {
  if (typeof value === 'string') {
    visit(value);
  } else if (Array.isArray(value)) {
    value.forEach(item => eachString(item, visit));
  } else if (value && typeof value === 'object') {
    Object.values(value).forEach(item => eachString(item, visit));
  }
}

/** Names of the filters a workflow source's inputs use, in order of first use (also names no filter has). */
export function inputFilters(inputs: Record<string, unknown>): string[] {
  const names = new Set<string>();
  eachString(inputs, text => {
    for (const match of text.matchAll(placeholder)) {
      names.add(match[1]);
    }
  });
  return [...names];
}

/**
 * The inputs with every `{{filterId}}`, `{{rangeId.days}}`, `{{rangeId.start}}`, `{{rangeId.end}}` and `{{rangeId.last}}` filled in.
 * A string that is nothing but one placeholder becomes the value itself, so `"{{range.days}}"` gives a number.
 */
export function fillInputs(
  inputs: Record<string, unknown>,
  filters: readonly PageFilter[],
  values: FilterValues,
  now: number = Date.now(),
): Record<string, unknown> {
  const lookup = (id: string, part: string | undefined): string | number | undefined => {
    const filter = filters.find(item => item.id === id);
    if (!filter) {
      return undefined;
    }
    const value = (Object.hasOwn(values, id) ? values[id] : undefined) ?? filter.value;
    if (!part) {
      return value;
    }
    const range = filter.type === 'dateRange' ? resolveRange(value, now) : undefined;
    return range?.[part as keyof ResolvedRange];
  };
  const fill = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(fill);
    }
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item)]));
    }
    if (typeof value !== 'string') {
      return value;
    }
    const matches = [...value.matchAll(placeholder)];
    if (matches.length === 1 && matches[0][0] === value.trim()) {
      return lookup(matches[0][1], matches[0][2]) ?? value;
    }
    return value.replace(placeholder, (whole, id: string, part: string | undefined) => String(lookup(id, part) ?? whole));
  };
  return fill(inputs) as Record<string, unknown>;
}

/** The part of the filter values one source depends on, for comparing saved results with the current choice. */
export function usedFilterValues(source: WorkflowSource, values: FilterValues): FilterValues {
  return Object.fromEntries(inputFilters(source.inputs).filter(id => Object.hasOwn(values, id)).map(id => [id, values[id]]));
}
