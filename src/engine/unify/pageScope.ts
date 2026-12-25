/**
 * Turns an interface page's live data into what its blocks show: tables with pending edits and calculated columns
 * applied, the scope expressions run in, and the points and rows of charts, tables and stats. Pure, like
 * pageExpression.ts: the renderer draws from it and the engine checks a page against its data with it (checkPage).
 */
import {
  isFormulaColumn,
  resolveRange,
  type ChartBlock,
  type FilterValues,
  type InterfacePage,
  type PageBlock,
  type PageFilter,
  type PageScalar,
  type PageSourceState,
  type StatItem,
  type TableBlock,
  type TableCell,
  type TableColumn,
  type TableFormulaColumn,
  type TableRow,
  type TableSource,
} from './interfacePage';
import { compareValues, compileExpression, rowScope, toRows, type Scope } from './pageExpression';

/* ---------- Tables ---------- */

/** One cell the user changed but has not applied. */
export interface PendingEdit {
  /** What the file said when the edit started. */
  from: PageScalar;
  to: PageScalar;
}

/** By row key, then field path. */
export type PendingEdits = Record<string, Record<string, PendingEdit>>;

export interface EvaluatedCell {
  /** With the pending edit applied, or the calculated result. */
  value: unknown;
  /** The cell in the file. Absent for calculated columns and for fields the row does not have. */
  cell?: TableCell;
  /** Set when the cell has an edit that is not applied yet. */
  pending?: PendingEdit;
  /** The file changed underneath the pending edit: it no longer says `pending.from`. */
  outdated?: boolean;
}

export interface EvaluatedRow {
  key: string;
  line: number;
  /** By column id. */
  cells: Record<string, EvaluatedCell>;
  /** What expressions see: fields (nested, so `DamageMultipliers.Infantry` works), column ids and `key`. */
  values: Record<string, unknown>;
}

export interface EvaluatedTable {
  columns: TableColumn[];
  rows: EvaluatedRow[];
  /** First problem met while evaluating `where` or a calculated column. */
  error?: string;
}

/** The source's columns, or one per plain field found in the rows when it names none. */
export function tableColumns(source: TableSource, rows: readonly TableRow[]): TableColumn[] {
  if (source.columns) {
    return source.columns;
  }
  const fields = new Set<string>();
  for (const row of rows) {
    for (const field of Object.keys(row.cells)) {
      fields.add(field);
    }
  }
  return [...fields].map(field => {
    const dot = field.lastIndexOf('.');
    return {
      id: field,
      field,
      label: field.slice(dot + 1),
      ...(dot > 0 ? { group: field.slice(0, dot) } : {}),
    };
  });
}

/** Calculated columns so that each comes after the ones it uses, plus the ids that depend on themselves. */
export function formulaOrder(columns: readonly TableColumn[]): { ordered: TableFormulaColumn[]; circular: string[] } {
  const formulas = new Map(columns.filter(isFormulaColumn).map(column => [column.id, column]));
  const ordered: TableFormulaColumn[] = [];
  const circular = new Set<string>();
  const state = new Map<string, 'open' | 'done'>();
  const visit = (column: TableFormulaColumn): void => {
    if (state.get(column.id) === 'done') {
      return;
    }
    if (state.get(column.id) === 'open') {
      circular.add(column.id);
      return;
    }
    state.set(column.id, 'open');
    let names: string[] = [];
    try {
      names = compileExpression(column.formula).names;
    } catch {
      // Reported when the column is evaluated.
    }
    for (const name of names) {
      const other = formulas.get(name);
      if (other) {
        visit(other);
      }
    }
    state.set(column.id, 'done');
    ordered.push(column);
  };
  formulas.forEach(visit);
  return {
    ordered: ordered.filter(column => !circular.has(column.id)),
    circular: [...circular],
  };
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let current = target;
  for (const part of parts.slice(0, -1)) {
    const next = Object.hasOwn(current, part) ? current[part] : undefined;
    if (typeof next === 'object' && next !== null) {
      current = next as Record<string, unknown>;
    } else {
      const created: Record<string, unknown> = Object.create(null);
      current[part] = created;
      current = created;
    }
  }
  current[parts[parts.length - 1]] = value;
}

/**
 * The rows a table source shows. `scope` is for `where` and formulas that mention other sources or filters.
 * Edits of cells the row does not have are ignored.
 */
export function evaluateTable(source: TableSource, rows: readonly TableRow[], pending: PendingEdits = {}, scope: Scope = { values: {} }): EvaluatedTable {
  const columns = tableColumns(source, rows);
  const { ordered, circular } = formulaOrder(columns);
  let error: string | undefined = circular.length ? `Calculated column "${circular[0]}" depends on itself.` : undefined;
  const attempt = (text: string, current: Scope): unknown => {
    try {
      return compileExpression(text).evaluate(current);
    } catch (problem) {
      error ??= problem instanceof Error ? problem.message : String(problem);
      return undefined;
    }
  };

  const evaluated: EvaluatedRow[] = [];
  rows.forEach((row, index) => {
    const values: Record<string, unknown> = Object.create(null);
    values.key = row.key;
    const edits = Object.hasOwn(pending, row.key) ? pending[row.key] : {};
    const current = (field: string): EvaluatedCell => {
      const cell = Object.hasOwn(row.cells, field) ? row.cells[field] : undefined;
      const edit = cell && Object.hasOwn(edits, field) ? edits[field] : undefined;
      if (!cell || !edit) {
        return { value: cell?.value ?? undefined, cell };
      }
      return {
        value: edit.to,
        cell,
        pending: edit,
        ...(cell.value !== edit.from ? { outdated: true } : {}),
      };
    };
    for (const field of Object.keys(row.cells)) {
      setPath(values, field, current(field).value);
    }
    const cells: Record<string, EvaluatedCell> = Object.create(null);
    for (const column of columns) {
      if (!isFormulaColumn(column)) {
        cells[column.id] = current(column.field);
        if (!column.id.includes('.')) {
          values[column.id] = cells[column.id].value;
        }
      }
    }
    for (const column of ordered) {
      const value = attempt(column.formula, rowScope(values, index, scope));
      values[column.id] = value;
      cells[column.id] = { value };
    }
    for (const id of circular) {
      cells[id] = { value: undefined };
    }
    if (source.where && !attempt(source.where, rowScope(values, index, scope))) {
      return;
    }
    evaluated.push({ key: row.key, line: row.line, cells, values });
  });
  return { columns, rows: evaluated, ...(error ? { error } : {}) };
}

/* ---------- Page scope ---------- */

/** What `filters` holds: a select filter's value, a date filter's `{ value, days, start, end, last }`. */
function filterScope(filters: readonly PageFilter[], values: FilterValues): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null);
  for (const filter of filters) {
    const value = (Object.hasOwn(values, filter.id) ? values[filter.id] : undefined) ?? filter.value;
    result[filter.id] = filter.type === 'dateRange' ? { value, ...resolveRange(value) } : value;
  }
  return result;
}

/** `sources` holds each source's value: a workflow's outputs, or a table's `rows.map(row => row.values)`. */
export function pageScope(
  page: InterfacePage,
  sources: Record<string, unknown>,
  filters: FilterValues,
  controls: Record<string, unknown> = {},
): Scope {
  return {
    values: {
      filters: filterScope(page.filters, filters),
      controls,
      ...sources,
    },
  };
}

/* ---------- Blocks ---------- */

export interface ChartPoint {
  x: unknown;
  /** One per series. */
  values: (number | undefined)[];
  label?: string;
  group?: string;
}

export interface ChartData {
  points: ChartPoint[];
  target?: number;
  error?: string;
}

export interface TableData {
  /** One value per column, for each row. */
  rows: unknown[][];
  error?: string;
}

export interface StatData {
  value: unknown;
  delta?: number;
  trend?: number[];
  error?: string;
}

function message(problem: unknown): string {
  return problem instanceof Error ? problem.message : String(problem);
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function sortedScopes(rowsText: string, sort: string | undefined, limit: number | undefined, scope: Scope): Scope[] {
  let scopes = toRows(compileExpression(rowsText).evaluate(scope)).map((row, index) => rowScope(row, index, scope));
  if (sort) {
    const expression = compileExpression(sort);
    const keyed = scopes.map(current => ({ current, value: expression.evaluate(current) }));
    keyed.sort((left, right) => compareValues(left.value, right.value));
    scopes = keyed.map(item => item.current);
  }
  return limit === undefined ? scopes : scopes.slice(0, limit);
}

function optionalText(value: unknown): string | undefined {
  return value === undefined || value === null ? undefined : String(value);
}

export function chartData(block: ChartBlock, scope: Scope): ChartData {
  try {
    const x = compileExpression(block.x);
    const series = block.series.map(item => compileExpression(item.y));
    const label = block.label ? compileExpression(block.label) : undefined;
    const group = block.group ? compileExpression(block.group) : undefined;
    const points = sortedScopes(block.rows, block.sort, block.limit, scope).map(current => ({
      x: x.evaluate(current),
      values: series.map(expression => number(expression.evaluate(current))),
      label: optionalText(label?.evaluate(current)),
      group: optionalText(group?.evaluate(current)),
    }));
    const target = block.target ? number(compileExpression(block.target).evaluate(scope)) : undefined;
    return { points, target };
  } catch (problem) {
    return { points: [], error: message(problem) };
  }
}

export function tableData(block: TableBlock, scope: Scope): TableData {
  try {
    const columns = block.columns.map(column => compileExpression(column.value));
    const rows = sortedScopes(block.rows, block.sort, block.limit, scope).map(current => columns.map(column => column.evaluate(current)));
    return { rows };
  } catch (problem) {
    return { rows: [], error: message(problem) };
  }
}

export function statData(item: StatItem, scope: Scope): StatData {
  try {
    const trend = item.trend ? toRows(compileExpression(item.trend).evaluate(scope)) : undefined;
    return {
      value: compileExpression(item.value).evaluate(scope),
      delta: item.delta ? number(compileExpression(item.delta).evaluate(scope)) : undefined,
      trend: trend?.map(number).filter((value): value is number => value !== undefined),
    };
  } catch (problem) {
    return { value: undefined, error: message(problem) };
  }
}

/** Every expression of a block that runs in the page's own scope (not per row). */
export function pageExpressions(block: PageBlock): string[] {
  switch (block.type) {
    case 'stats':
      return block.items.flatMap(item => [item.value, item.delta, item.trend]).filter((text): text is string => Boolean(text));
    case 'chart':
      return [block.rows, block.target].filter((text): text is string => Boolean(text));
    case 'table':
      return [block.rows];
    default:
      return [];
  }
}

/** Ids of the sources a block draws from. Per-row expressions count too, because they may reach for another source. */
export function blockSources(block: PageBlock, page: InterfacePage): string[] {
  const ids = page.sources.map(source => source.id);
  if (block.type === 'grid') {
    return ids.filter(id => id === block.source);
  }
  if (block.type === 'custom') {
    return ids;
  }
  const texts = pageExpressions(block);
  if (block.type === 'chart') {
    texts.push(block.x, ...block.series.map(series => series.y));
  }
  if (block.type === 'table') {
    texts.push(...block.columns.map(column => column.value));
  }
  const names = new Set<string>();
  for (const text of texts) {
    try {
      compileExpression(text).names.forEach(name => names.add(name));
    } catch {
      // A broken expression is reported where it is used.
    }
  }
  return ids.filter(id => names.has(id));
}

/* ---------- Checking a page against its data ---------- */

export interface PageProblem {
  blockId?: string;
  sourceId?: string;
  message: string;
}

/**
 * Expressions that give nothing with the data there is now, which is how an agent notices a mistyped field. Blocks
 * whose sources have no data yet are skipped.
 */
export function checkPage(
  page: InterfacePage,
  states: readonly PageSourceState[],
  filters: FilterValues,
  controls: Record<string, unknown> = {},
): PageProblem[] {
  const problems: PageProblem[] = [];
  const values: Record<string, unknown> = Object.create(null);
  const tables = new Map<string, EvaluatedTable>();
  for (const source of page.sources) {
    const state = states.find(item => item.sourceId === source.id);
    if (state?.error) {
      problems.push({ sourceId: source.id, message: state.error });
    }
    if (source.type === 'workflow') {
      if (state?.data !== undefined) {
        values[source.id] = state.data;
      }
      continue;
    }
    if (!state?.rows) {
      continue;
    }
    const table = evaluateTable(source, state.rows);
    tables.set(source.id, table);
    values[source.id] = table.rows.map(row => row.values);
    if (table.error) {
      problems.push({ sourceId: source.id, message: table.error });
    }
    if (!table.rows.length) {
      problems.push({ sourceId: source.id, message: 'The table has no rows.' });
      continue;
    }
    for (const column of table.columns) {
      if (table.rows.every(row => row.cells[column.id]?.value === undefined && !row.cells[column.id]?.cell)) {
        problems.push({ sourceId: source.id, message: `Column "${column.id}" is empty in every row.` });
      }
    }
  }
  const scope = pageScope(page, values, filters, controls);
  for (const block of page.blocks) {
    if (blockSources(block, page).some(id => !Object.hasOwn(values, id))) {
      continue;
    }
    const report = (text: string) => problems.push({ blockId: block.id, message: text });
    if (block.type === 'stats') {
      for (const item of block.items) {
        const data = statData(item, scope);
        if (data.error || data.value === undefined || data.value === null) {
          report(data.error ?? `"${item.label}" gives nothing: ${item.value}`);
        }
      }
    }
    if (block.type === 'chart') {
      const data = chartData(block, scope);
      if (data.error || !data.points.length) {
        report(data.error ?? `rows gives no rows: ${block.rows}`);
        continue;
      }
      if (data.points.every(point => point.x === undefined || point.x === null)) {
        report(`x gives nothing: ${block.x}`);
      }
      block.series.forEach((series, index) => {
        if (data.points.every(point => point.values[index] === undefined)) {
          report(`Series "${series.label}" gives no numbers: ${series.y}`);
        }
      });
    }
    if (block.type === 'table') {
      const data = tableData(block, scope);
      if (data.error || !data.rows.length) {
        report(data.error ?? `rows gives no rows: ${block.rows}`);
        continue;
      }
      block.columns.forEach((column, index) => {
        if (data.rows.every(row => row[index] === undefined || row[index] === null)) {
          report(`Column "${column.label}" gives nothing: ${column.value}`);
        }
      });
    }
    if (block.type === 'grid') {
      const known = new Set(tables.get(block.source)?.columns.map(column => column.id));
      for (const id of block.columns ?? []) {
        if (!known.has(id)) {
          report(`Column "${id}" is not in "${block.source}".`);
        }
      }
    }
  }
  return problems;
}
