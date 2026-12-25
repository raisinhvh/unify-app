/**
 * The columns the balance sheet shows, what a cell says as text, and how wide each column has to be. Pure: the text
 * measuring is passed in (measure.ts), so everything here can be tested without a page.
 */
import { isFormulaColumn, type TableCell, type TableColumn } from '@engine/unify/interfacePage';
import type { EvaluatedCell, EvaluatedRow, EvaluatedTable } from '@engine/unify/pageScope';
import { formatValue } from '../format';
import { decimalsOf } from './input';

/** The column id of the row's key in the file, shown when the block names no name column. */
export const keyColumnId = '#key';

export type ColumnKind = 'number' | 'text' | 'boolean';

export interface GridColumn {
  id: string;
  label: string;
  kind: ColumnKind;
  /** The first column, which stays in place. */
  isName: boolean;
  /** Absent for calculated columns and for the row key. */
  field?: string;
  formula?: string;
  readOnly: boolean;
  unit?: string;
  digits?: number;
  min?: number;
  max?: number;
  step?: number;
  group?: string;
  /** Values offered in a menu; empty when the text is free. */
  choices: string[];
}

export interface ColumnGroup {
  label: string;
  start: number;
  span: number;
}

const mostChoices = 12;
const formulaDigits = 2;
const rawDigits = 3;

function kindOf(column: TableColumn, rows: readonly EvaluatedRow[]): ColumnKind {
  const types = new Set(rows.map(row => typeof row.cells[column.id]?.value).filter(type => type !== 'undefined'));
  if (types.size !== 1) {
    return types.size === 0 && isFormulaColumn(column) ? 'number' : 'text';
  }
  const [type] = types;
  return type === 'number' || type === 'boolean' ? type : 'text';
}

/** Text that repeats from row to row is a choice, such as a rarity; text that differs everywhere is free. */
function choicesOf(column: TableColumn, rows: readonly EvaluatedRow[]): string[] {
  const texts = rows.map(row => row.cells[column.id]?.value).filter((value): value is string => typeof value === 'string' && value !== '');
  const distinct = [...new Set(texts)];
  return distinct.length < texts.length && distinct.length <= mostChoices ? distinct : [];
}

function gridColumn(column: TableColumn, rows: readonly EvaluatedRow[], isName: boolean): GridColumn {
  const kind = kindOf(column, rows);
  const shared = {
    id: column.id,
    label: column.label,
    kind,
    isName,
    unit: column.unit,
    digits: column.digits,
    group: isName ? undefined : column.group,
  };
  if (isFormulaColumn(column)) {
    return {
      ...shared,
      formula: column.formula,
      readOnly: true,
      choices: [],
    };
  }
  return {
    ...shared,
    field: column.field,
    readOnly: column.readOnly === true,
    min: column.min,
    max: column.max,
    step: column.step,
    choices: kind === 'text' && !isName ? choicesOf(column, rows) : [],
  };
}

const keyColumn: GridColumn = {
  id: keyColumnId,
  label: 'Name',
  kind: 'text',
  isName: true,
  readOnly: true,
  choices: [],
};

/** The name column first, then the ones asked for, or all of them. */
export function gridColumns(table: EvaluatedTable, wanted: readonly string[] | undefined, nameColumn: string | undefined): GridColumn[] {
  const byId = new Map(table.columns.map(column => [column.id, column]));
  const name = nameColumn === undefined ? undefined : byId.get(nameColumn);
  const shown = (wanted ?? table.columns.map(column => column.id))
    .map(id => byId.get(id))
    .filter((column): column is TableColumn => column !== undefined && column !== name);
  return [
    name ? gridColumn(name, table.rows, true) : keyColumn,
    ...shown.map(column => gridColumn(column, table.rows, false)),
  ];
}

export function cellOf(row: EvaluatedRow, columnId: string): EvaluatedCell {
  if (columnId === keyColumnId) {
    return { value: row.key };
  }
  return row.cells[columnId] ?? { value: undefined };
}

/** Neighbours with the same group share one heading. */
export function columnGroups(columns: readonly GridColumn[]): ColumnGroup[] {
  const groups: ColumnGroup[] = [];
  columns.forEach((column, index) => {
    const last = groups[groups.length - 1];
    if (last && index > 1 && last.label === (column.group ?? '')) {
      last.span += 1;
      return;
    }
    groups.push({
      label: column.group ?? '',
      start: index,
      span: 1,
    });
  });
  return groups;
}

const knownNumbers = new Map<string, string>();
const mostKnown = 5000;

/** Making a number format is slow, and scrolling shows the same numbers again and again. */
function numberText(value: number, unit: string | undefined, digits: number): string {
  const id = `${value} ${digits} ${unit ?? ''}`;
  let text = knownNumbers.get(id);
  if (text === undefined) {
    text = formatValue(value, { unit, digits });
    if (knownNumbers.size >= mostKnown) {
      knownNumbers.clear();
    }
    knownNumbers.set(id, text);
  }
  return text;
}

/** A value as the cell shows it. A number that is written in the file keeps all its digits unless the column says. */
export function shownText(column: GridColumn, value: unknown, cell?: TableCell): string {
  if (value === undefined || value === null) {
    return cell?.raw ?? '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value !== 'number') {
    return formatValue(value);
  }
  let digits = column.digits;
  if (digits === undefined) {
    digits = column.formula ? formulaDigits : decimalsOf(value);
  }
  return numberText(value, column.unit, cell?.raw === undefined ? digits : column.digits ?? Math.min(rawDigits, digits));
}

export const cellText = (column: GridColumn, { value, cell }: EvaluatedCell): string => shownText(column, value, cell);

/* ---------- Widths ---------- */

export type TextStyle = 'value' | 'name' | 'small' | 'heading';
export type Measure = (text: string, style: TextStyle) => number;

export interface WidthOptions {
  measure: Measure;
  /** Empty space left and right of a cell's text, together. */
  padding: number;
  /** Room for the small sign and the old value beside a changed one. */
  gap: number;
  /** Leave room for the old value beside the new one. */
  roomForChange: boolean;
  least: number;
  most: number;
}

/** The narrowest a heading can be on at most two lines. */
export function headingWidth(label: string, measure: Measure): number {
  const words = label.split(/\s+/).filter(Boolean);
  let best = measure(label, 'heading');
  for (let cut = 1; cut < words.length; cut += 1) {
    const lines = [words.slice(0, cut).join(' '), words.slice(cut).join(' ')];
    best = Math.min(best, Math.max(...lines.map(line => measure(line, 'heading'))));
  }
  return best;
}

/** The few values that can be the widest, so a long column is not formatted row by row. */
function widestValues(column: GridColumn, cells: readonly EvaluatedCell[]): string[] {
  if (column.kind !== 'number') {
    return [...new Set(cells.map(cell => cellText(column, cell)))];
  }
  const candidates = new Set<EvaluatedCell>();
  let least: EvaluatedCell | undefined;
  let most: EvaluatedCell | undefined;
  let longest: EvaluatedCell | undefined;
  for (const cell of cells) {
    if (typeof cell.value !== 'number') {
      candidates.add(cell);
      continue;
    }
    least = least === undefined || cell.value < (least.value as number) ? cell : least;
    most = most === undefined || cell.value > (most.value as number) ? cell : most;
    longest = longest === undefined || String(cell.value).length > String(longest.value).length ? cell : longest;
  }
  for (const cell of [least, most, longest]) {
    if (cell) {
      candidates.add(cell);
    }
  }
  return [...candidates].map(cell => cellText(column, cell));
}

function widestOf(texts: readonly string[], measure: Measure, style: TextStyle): number {
  return texts.reduce((widest, text) => Math.max(widest, measure(text, style)), 0);
}

/** `saved` are the rows as the file has them: what a changed cell shows beside its new value. */
export function naturalWidth(
  column: GridColumn,
  rows: readonly EvaluatedRow[],
  saved: readonly EvaluatedRow[],
  options: WidthOptions,
): number {
  const { measure } = options;
  const texts = widestValues(column, rows.map(row => cellOf(row, column.id)));
  const isName = column.id === keyColumnId;
  // Two pixels more for the line beside the names while the sheet is scrolled sideways.
  const widest = widestOf([...texts, ...column.choices], measure, isName ? 'name' : 'value') + (isName ? 2 : 0);
  let change = 0;
  if (options.roomForChange && column.kind === 'number') {
    change = widestOf(widestValues(column, saved.map(row => cellOf(row, column.id))), measure, 'small') + options.gap;
  }
  // The heading keeps room for the sort arrow.
  const heading = headingWidth(column.label, measure) + options.gap;
  const width = Math.max(widest + change, heading) + options.padding;
  return Math.ceil(Math.max(options.least, Math.min(options.most, width)));
}

/** Shares out space that is left over, but never makes a column more than half as wide again. */
export function fitWidths(widths: readonly number[], available: number): number[] {
  const total = widths.reduce((sum, width) => sum + width, 0);
  if (total <= 0 || total >= available) {
    return [...widths];
  }
  const stretch = Math.min(1.5, available / total);
  return widths.map(width => Math.floor(width * stretch));
}
