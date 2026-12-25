/**
 * The state of one balance sheet: its rows and columns, their order, the active cell and the selected range, the open
 * editor and the message at a cell. Editing is in edits.ts, keys in keyboard.ts, the pointer in pointer.ts.
 *
 * Cells are remembered by row key and column id, because every edit makes new row and column objects. The order of the
 * rows stays as it is while values change, so a row never runs away from under the user's hands.
 */
import { batch, createMemo, createSignal, onCleanup, untrack, type Accessor } from 'solid-js';
import { compileExpression, rowScope, type Expression } from '@engine/unify/pageExpression';
import type { GridBlock } from '../../../../protocol';
import { formatValue } from '../format';
import type { PageModel } from '../model';
import { cellOf, cellText, gridColumns, keyColumnId, type GridColumn } from './columns';
import { createLayout } from './layout';
import { nextSort, orderRows, type GridSort } from './order';
import { clampPosition, headerRow, rangeOf, type CellRange, type GridSize, type Position } from './selection';

export interface CellRef {
  row: string;
  column: string;
}

export interface GridMessage {
  at: CellRef;
  text: string;
  tone: 'info' | 'error';
}

export interface GridEditor {
  at: CellRef;
  text: string;
  /** replace: opened by typing, arrows move on to the next cell. edit: arrows move the caret. */
  mode: 'replace' | 'edit';
}

/** Stands for the header in a CellRef. */
const headerKey = '#header';
const messageTime = 6000;

function sameList(left: readonly unknown[] | undefined, right: readonly unknown[] | undefined): boolean {
  return left === right || (left !== undefined && right !== undefined && left.length === right.length && left.every((entry, index) => entry === right[index]));
}

function compiled(text: string | undefined): Expression | undefined {
  try {
    return text ? compileExpression(text) : undefined;
  } catch {
    return undefined;
  }
}

export function createGrid(model: Accessor<PageModel>, block: Accessor<GridBlock>) {
  const sourceId = () => block().source;
  const table = createMemo(() => model().table(sourceId()));
  const saved = createMemo(() => model().savedTable(sourceId()));

  /* ---------- Rows and columns ---------- */

  const columns = createMemo(() => {
    const current = saved();
    return current ? gridColumns(current, block().columns, block().nameColumn) : [];
  });
  const columnIds = createMemo(() => columns().map(column => column.id), [] as string[], { equals: sameList });
  const columnsById = createMemo(() => new Map(columns().map(column => [column.id, column])));
  const columnIndex = createMemo(() => new Map(columnIds().map((id, index) => [id, index])));
  const nameId = () => columnIds()[0] ?? keyColumnId;

  const rows = createMemo(() => new Map((table()?.rows ?? []).map(row => [row.key, row])));
  const savedRows = createMemo(() => new Map((saved()?.rows ?? []).map(row => [row.key, row])));
  const rowKeys = createMemo(() => [...rows().keys()], [] as string[], { equals: sameList });

  const nameOf = (key: string): string => {
    const row = rows().get(key);
    const column = columnsById().get(nameId());
    return (row && column && cellText(column, cellOf(row, column.id))) || key;
  };

  const groupExpression = createMemo(() => compiled(block().groupBy));
  /** The group of each row of `rowKeys`, by the values in the file. */
  const groupNames = createMemo<string[] | undefined>(() => {
    const expression = groupExpression();
    if (!expression) {
      return undefined;
    }
    const scope = model().savedScope();
    return rowKeys().map((key, index) => {
      const row = savedRows().get(key);
      try {
        const value = row && expression.evaluate(rowScope(row.values, index, scope));
        return value === undefined || value === null || value === '' ? '' : formatValue(value);
      } catch {
        return '';
      }
    });
  }, undefined, { equals: sameList });

  /* ---------- Order ---------- */

  const [sort, setSort] = createSignal<GridSort>();
  const [filter, setFilter] = createSignal('');
  const order = createMemo(() => {
    const names = groupNames();
    const keys = rowKeys();
    const groups = names && new Map(keys.map((key, index) => [key, names[index]]));
    const chosen = sort();
    const text = filter();
    return untrack(() => orderRows({
      keys,
      nameOf,
      ...(groups ? { groupOf: (key: string) => groups.get(key) ?? '' } : {}),
      sort: chosen,
      valueOf: (key, column) => {
        const row = rows().get(key);
        return row && cellOf(row, column).value;
      },
      filter: text,
    }));
  });
  const lines = () => order().lines;
  const rowIndex = createMemo(() => new Map(order().keys.map((key, index) => [key, index])));
  const size = (): GridSize => ({
    rows: order().keys.length,
    columns: columnIds().length,
  });

  /* ---------- Active cell and range ---------- */

  const [active, setActive] = createSignal<CellRef>();
  const [head, setHead] = createSignal<CellRef>();
  const [editor, setEditor] = createSignal<GridEditor>();
  const [message, setMessage] = createSignal<GridMessage>();
  const [announcement, setAnnouncement] = createSignal('');
  /** While the fill handle is dragged: the rows it would fill. */
  const [filling, setFilling] = createSignal<CellRange>();

  /** From a key or a press until the mouse moves again: no tooltips, which would also take the first Escape. */
  const [quiet, setQuiet] = createSignal(false);

  const locate = (ref: CellRef | undefined): Position | undefined => {
    const row = ref?.row === headerKey ? headerRow : ref && rowIndex().get(ref.row);
    const column = ref && columnIndex().get(ref.column);
    return row === undefined || column === undefined ? undefined : { row, column };
  };
  const refAt = ({ row, column }: Position): CellRef => ({
    row: row === headerRow ? headerKey : order().keys[row] ?? '',
    column: columnIds()[column] ?? '',
  });
  const position = createMemo(() => locate(active()));
  /** Where Tab enters the grid. */
  const entry = createMemo<Position>(() => position() ?? { row: size().rows ? 0 : headerRow, column: 0 });
  const range = createMemo<CellRange | undefined>(() => {
    const anchor = position();
    if (!anchor || anchor.row === headerRow) {
      return undefined;
    }
    const other = locate(head()) ?? anchor;
    return rangeOf(anchor, other.row === headerRow ? { row: 0, column: other.column } : other);
  });
  const several = createMemo(() => {
    const current = range();
    return current !== undefined && (current.top !== current.bottom || current.left !== current.right);
  });

  const layout = createLayout({
    columns,
    rows: () => table()?.rows ?? [],
    savedRows: () => saved()?.rows ?? [],
    lines,
    keptLine: () => {
      const at = position();
      return at && at.row >= 0 ? layoutLine(at.row) : undefined;
    },
  });
  function layoutLine(row: number): number | undefined {
    return layout.lineOfRow()[row];
  }

  /* ---------- Focus ---------- */

  let root: HTMLElement | undefined;

  const focusCell = () => {
    const at = position();
    if (!at || !root) {
      return;
    }
    const { row, column } = refAt(at);
    const cell = root.querySelector<HTMLElement>(`[data-row="${CSS.escape(row)}"][data-column="${CSS.escape(column)}"]`);
    cell?.focus({ preventScroll: true });
  };

  let messageTimer = 0;
  const clearMessage = () => {
    window.clearTimeout(messageTimer);
    setMessage(undefined);
  };
  const say = (at: CellRef, text: string, tone: GridMessage['tone'] = 'info') => {
    window.clearTimeout(messageTimer);
    setMessage({
      at,
      text,
      tone,
    });
    setAnnouncement(text);
    messageTimer = window.setTimeout(() => setMessage(undefined), messageTime);
  };
  onCleanup(() => window.clearTimeout(messageTimer));

  /** Makes a cell the active one, or with `extend` the other end of the range. */
  const select = (to: Position, extend = false, focus = true) => {
    const target = clampPosition(to, size());
    batch(() => {
      clearMessage();
      if (extend && position() && position()?.row !== headerRow) {
        setHead(refAt({ row: Math.max(0, target.row), column: target.column }));
      } else {
        setActive(refAt(target));
        setHead(undefined);
      }
    });
    layout.reveal(target);
    if (focus) {
      focusCell();
    }
  };
  const selectRange = (cells: CellRange) => {
    batch(() => {
      setActive(refAt({ row: cells.top, column: cells.left }));
      setHead(refAt({ row: cells.bottom, column: cells.right }));
    });
    focusCell();
  };

  const sortBy = (column: string) => {
    const next = nextSort(sort(), column);
    setSort(next);
    const label = columnsById().get(column)?.label ?? column;
    const direction = next?.descending ? 'highest first' : 'lowest first';
    setAnnouncement(next ? `Sorted by ${label}, ${direction}` : 'In the order of the file');
  };

  /* ---------- What is in a cell ---------- */

  const cellAt = (ref: CellRef) => {
    const row = rows().get(ref.row);
    return row && cellOf(row, ref.column);
  };

  /** Why a cell cannot be edited; undefined when it can. */
  const lockedBecause = (ref: CellRef): string | undefined => {
    const column = columnsById().get(ref.column);
    if (!column) {
      return 'This cannot be edited';
    }
    if (column.id === keyColumnId) {
      return 'This is the entry\'s name in the file. Change it there.';
    }
    if (column.formula !== undefined) {
      return `Calculated: ${column.formula}`;
    }
    const cell = cellAt(ref)?.cell;
    if (!cell) {
      return `${nameOf(ref.row)} has no ${column.label} in the file`;
    }
    if (!cell.editable) {
      return cell.raw === undefined ? 'This is calculated in the file' : `Written as ${cell.raw} in the file. Change it there.`;
    }
    if (column.readOnly) {
      return 'This column can only be read';
    }
    return model().editable() ? undefined : 'Nothing can be changed until the page\'s own file is fixed';
  };

  const pending = createMemo(() => {
    const changedRows = new Set<string>();
    const outdated: CellRef[] = [];
    let cells = 0;
    for (const row of table()?.rows ?? []) {
      for (const column of columns()) {
        const cell = cellOf(row, column.id);
        if (cell.pending) {
          cells += 1;
          changedRows.add(row.key);
        }
        if (cell.outdated) {
          outdated.push({ row: row.key, column: column.id });
        }
      }
    }
    return {
      cells,
      rows: changedRows.size,
      outdated,
    };
  });

  return {
    model,
    sourceId,
    table,
    columns,
    columnIds,
    columnsById,
    rows,
    savedRows,
    rowKeys,
    nameOf,
    grouped: () => groupNames() !== undefined,
    order,
    lines,
    size,
    sort,
    sortBy,
    filter,
    setFilter,
    layout,
    position,
    head: () => locate(head()),
    entry,
    range,
    several,
    refAt,
    locate,
    select,
    selectRange,
    focusCell,
    setRoot: (element: HTMLElement) => {
      root = element;
    },
    root: () => root,
    editor,
    setEditor,
    message,
    say,
    clearMessage,
    announcement,
    setAnnouncement,
    filling,
    setFilling,
    quiet,
    setQuiet,
    cellAt,
    lockedBecause,
    pending,
  };
}

export type Grid = ReturnType<typeof createGrid>;
export type { GridColumn };
