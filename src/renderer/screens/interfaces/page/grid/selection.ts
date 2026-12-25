/**
 * Positions and ranges of the balance sheet, by index: where a key moves to, what a paste covers, what a fill repeats.
 * Pure. Row -1 is the header.
 */

export interface Position {
  row: number;
  column: number;
}

export interface GridSize {
  rows: number;
  columns: number;
}

/** All four edges are inside the range. */
export interface CellRange {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export type Direction = 'up' | 'down' | 'left' | 'right';

export const headerRow = -1;

function clamp(value: number, least: number, most: number): number {
  return Math.max(least, Math.min(most, value));
}

export function clampPosition({ row, column }: Position, size: GridSize): Position {
  return {
    row: clamp(row, headerRow, size.rows - 1),
    column: clamp(column, 0, size.columns - 1),
  };
}

export function rangeOf(anchor: Position, head: Position): CellRange {
  return {
    top: Math.min(anchor.row, head.row),
    left: Math.min(anchor.column, head.column),
    bottom: Math.max(anchor.row, head.row),
    right: Math.max(anchor.column, head.column),
  };
}

export function rangeSize(range: CellRange): GridSize {
  return {
    rows: range.bottom - range.top + 1,
    columns: range.right - range.left + 1,
  };
}

export function rangeHas(range: CellRange, { row, column }: Position): boolean {
  return row >= range.top && row <= range.bottom && column >= range.left && column <= range.right;
}

/** Row by row, left to right. */
export function rangeCells(range: CellRange): Position[] {
  const cells: Position[] = [];
  for (let row = range.top; row <= range.bottom; row += 1) {
    for (let column = range.left; column <= range.right; column += 1) {
      cells.push({ row, column });
    }
  }
  return cells;
}

/** `far` goes to the edge of the table. Going up from the first row reaches the header only one step at a time. */
export function step(from: Position, direction: Direction, size: GridSize, far = false): Position {
  const vertical = direction === 'up' || direction === 'down';
  const sign = direction === 'up' || direction === 'left' ? -1 : 1;
  if (!far) {
    return clampPosition({
      row: from.row + (vertical ? sign : 0),
      column: from.column + (vertical ? 0 : sign),
    }, size);
  }
  if (vertical) {
    return {
      row: sign < 0 ? Math.min(0, size.rows - 1) : size.rows - 1,
      column: from.column,
    };
  }
  return {
    row: from.row,
    column: sign < 0 ? 0 : size.columns - 1,
  };
}

/** The next cell for Tab, going on in the next row. Undefined past either end, where Tab leaves the grid. */
export function tabStep({ row, column }: Position, back: boolean, size: GridSize): Position | undefined {
  const index = row * size.columns + column + (back ? -1 : 1);
  if (index < 0 || index >= size.rows * size.columns) {
    return undefined;
  }
  return {
    row: Math.floor(index / size.columns),
    column: index % size.columns,
  };
}

/**
 * What a pasted block covers: the whole selection when the block fits it a whole number of times, otherwise down and
 * right from its first cell, cut at the edge of the table.
 */
export function pasteRange(selection: CellRange, block: GridSize, size: GridSize): CellRange {
  const selected = rangeSize(selection);
  const repeats = selected.rows % block.rows === 0 && selected.columns % block.columns === 0;
  if (repeats) {
    return selection;
  }
  return {
    top: selection.top,
    left: selection.left,
    bottom: Math.min(size.rows - 1, selection.top + block.rows - 1),
    right: Math.min(size.columns - 1, selection.left + block.columns - 1),
  };
}

/** The rows a fill adds when the handle is dragged to `row`. Undefined while it is still inside the range. */
export function extendRows(range: CellRange, row: number): CellRange | undefined {
  if (row > range.bottom) {
    return { ...range, top: range.bottom + 1, bottom: row };
  }
  return row >= 0 && row < range.top ? { ...range, top: row, bottom: range.top - 1 } : undefined;
}

/** The row of `range` whose value goes into `row`, so a pattern of several rows repeats in both directions. */
export function fillSource(range: CellRange, row: number): number {
  const height = range.bottom - range.top + 1;
  return range.top + ((((row - range.top) % height) + height) % height);
}
