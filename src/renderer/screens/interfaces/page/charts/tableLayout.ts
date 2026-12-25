/**
 * Column widths and row order of a read-only page table (blocks/TableBlock.tsx).
 *
 *   isNumberColumn(rows, index, column)                  right aligned, with figures of one width
 *   columnWidths(rows, columns, numeric, fonts, room)    px per column: `room` together, more when it does not fit
 *   sortedRows(rows, { column, descending })             missing values last in both directions
 */
import { compareValues } from '@engine/unify/pageExpression';
import type { TableBlockColumn } from '@engine/unify/interfacePage';
import { formatValue } from '../format';
import { textWidth } from './text';

export interface TableSort {
  column: number;
  /** High to low, Z to A. */
  descending: boolean;
}

export interface TableFonts {
  head: string;
  body: string;
  scale: number;
}

export type TableRows = readonly (readonly unknown[])[];

/** Room at both sides of a cell's text, and for the sort arrow with its gap, px. */
const cellPadding = 18;
const arrowRoom = 16;
const widestText = 280;
const narrowestText = 96;
/** Only this many of the longest texts of a column are measured. */
const measuredTexts = 16;

function isMissing(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

export function isNumberColumn(rows: TableRows, index: number, column: TableBlockColumn): boolean {
  if (column.format === 'text' || column.format === 'date') {
    return false;
  }
  let found = false;
  for (const row of rows) {
    if (isMissing(row[index])) {
      continue;
    }
    if (typeof row[index] !== 'number') {
      return false;
    }
    found = true;
  }
  return found;
}

function widestCell(rows: TableRows, index: number, column: TableBlockColumn, font: string): number {
  const values = rows.map(row => row[index]).filter(value => !isMissing(value));
  const longest = values
    .map(value => ({ value, length: typeof value === 'object' ? 60 : String(value).length }))
    .sort((left, right) => right.length - left.length)
    .slice(0, measuredTexts)
    .map(entry => entry.value);
  // A long fraction is not a wide number once it is rounded, so the extremes are measured as well.
  const numbers = values.filter((value): value is number => typeof value === 'number');
  if (numbers.length) {
    longest.push(
      numbers.reduce((most, value) => Math.max(most, value)),
      numbers.reduce((least, value) => Math.min(least, value)),
    );
  }
  return longest.reduce<number>((widest, value) => Math.max(widest, textWidth(formatValue(value, column), font)), 0);
}

export function columnWidths(
  rows: TableRows,
  columns: readonly TableBlockColumn[],
  numeric: readonly boolean[],
  fonts: TableFonts,
  room: number,
): number[] {
  const natural = columns.map((column, index) => {
    const head = textWidth(column.label, fonts.head) + arrowRoom;
    const text = Math.max(head, widestCell(rows, index, column, fonts.body)) + cellPadding;
    return Math.ceil(numeric[index] ? text : Math.min(text, widestText * fonts.scale));
  });
  const total = natural.reduce((sum, width) => sum + width, 0);
  if (total <= room) {
    return natural.map(width => width + (room - total) * (width / total));
  }
  const spare = natural.map((width, index) => (numeric[index] ? 0 : Math.max(0, width - narrowestText * fonts.scale)));
  const allSpare = spare.reduce((sum, width) => sum + width, 0);
  const share = allSpare ? Math.min(1, (total - room) / allSpare) : 0;
  return natural.map((width, index) => width - spare[index] * share);
}

export function sortedRows(rows: TableRows, sort: TableSort | undefined): TableRows {
  if (!sort) {
    return rows;
  }
  const { column, descending } = sort;
  return [...rows].sort((left, right) => {
    const a = left[column];
    const b = right[column];
    if (isMissing(a) || isMissing(b)) {
      return Number(isMissing(a)) - Number(isMissing(b));
    }
    return descending ? compareValues(b, a) : compareValues(a, b);
  });
}

/** Where a value's bar starts and how long it is, in percent of the cell. Zero is not at the left with negatives. */
export function barSpan(value: unknown, least: number, most: number): { left: string; width: string } | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value === 0 || most <= least) {
    return undefined;
  }
  const place = (number: number) => ((number - least) / (most - least)) * 100;
  const start = place(Math.min(0, value));
  return {
    left: `${start}%`,
    width: `${place(Math.max(0, value)) - start}%`,
  };
}
