/**
 * Copy, paste and fill of ranges in the balance sheet. Values that a cell cannot take leave it as it was, and a message
 * at the active cell says how many and why.
 */
import type { PageScalar } from '@engine/unify/interfacePage';
import { fromText, toText } from './clipboard';
import { cellOf } from './columns';
import type { CellRef, Grid } from './createGrid';
import { count, type GridEdits, type RefChange } from './edits';
import { brokenLimit, parseBoolean, parseNumber } from './input';
import { extendRows, fillSource, pasteRange, rangeCells, rangeSize, type CellRange } from './selection';

type Refusal = 'locked' | 'limit' | 'type';
type Fitted = { value: PageScalar } | { refused: Refusal };

export function createTransfer(grid: Grid, edits: GridEdits) {
  /** The value as the type the cell has in the file. */
  const fit = (ref: CellRef, given: unknown): Fitted => {
    const column = edits.columnOf(ref);
    if (!column || !edits.isOpen(ref)) {
      return { refused: 'locked' };
    }
    const kind = typeof edits.valueOf(ref);
    let value: PageScalar | undefined;
    if (kind === 'number') {
      value = typeof given === 'number' ? given : parseNumber(String(given), column.unit);
    } else if (kind === 'boolean') {
      value = typeof given === 'boolean' ? given : parseBoolean(String(given));
    } else {
      value = String(given);
    }
    if (value === undefined) {
      return { refused: 'type' };
    }
    return typeof value === 'number' && brokenLimit(value, column) ? { refused: 'limit' } : { value };
  };

  /** Empty cells of the source leave the target as it is. */
  const place = (range: CellRange, done: string, given: (row: number, column: number) => unknown) => {
    const changes: RefChange[] = [];
    const refused: Record<Refusal, number> = {
      locked: 0,
      limit: 0,
      type: 0,
    };
    for (const cell of rangeCells(range)) {
      const value = given(cell.row, cell.column);
      if (value === undefined || value === null || value === '') {
        continue;
      }
      const ref = grid.refAt(cell);
      const fitted = fit(ref, value);
      if ('refused' in fitted) {
        refused[fitted.refused] += 1;
      } else {
        changes.push({
          ref,
          value: fitted.value,
        });
      }
    }
    edits.send(changes);
    const total = refused.locked + refused.limit + refused.type;
    const at = edits.activeRef();
    if (!total || !at) {
      grid.clearMessage();
      grid.setAnnouncement(`${done} ${count(changes.length, 'cell')}`);
      return;
    }
    const reasons = [
      refused.locked ? `${refused.locked} cannot be edited` : '',
      refused.limit ? `${refused.limit} would pass a limit` : '',
      refused.type ? `${refused.type} got a value that does not fit` : '',
    ].filter(Boolean);
    grid.say(at, `${done} ${count(changes.length, 'cell')}. ${total} left alone: ${reasons.join(', ')}.`);
  };

  /** The range as text for the clipboard, with every digit. */
  const copy = (): string | undefined => {
    const range = grid.range();
    if (!range) {
      return undefined;
    }
    const ids = grid.columnIds().slice(range.left, range.right + 1);
    const keys = grid.order().keys.slice(range.top, range.bottom + 1);
    const rows = keys.map(key => {
      const row = grid.rows().get(key);
      return ids.map(id => {
        const cell = row && cellOf(row, id);
        return cell?.value ?? cell?.cell?.raw;
      });
    });
    grid.setAnnouncement(`Copied ${count(keys.length * ids.length, 'cell')}`);
    return toText(rows);
  };

  const paste = (text: string) => {
    const selection = grid.range();
    if (!selection || !text) {
      return;
    }
    const block = fromText(text);
    const columns = Math.max(...block.map(row => row.length));
    const range = pasteRange(selection, { rows: block.length, columns }, grid.size());
    grid.selectRange(range);
    place(range, 'Pasted', (row, column) => block[(row - range.top) % block.length][(column - range.left) % columns]);
  };

  const fill = (target: CellRange, source: CellRange) => {
    // Read before anything changes.
    const values = new Map(rangeCells(source).map(cell => [`${cell.row}:${cell.column}`, edits.valueOf(grid.refAt(cell))]));
    place(target, 'Filled', (row, column) => values.get(`${fillSource(source, row)}:${column}`));
  };

  /** Ctrl+D: the first row of the range into the others; a single row takes the row above it. */
  const fillDown = () => {
    const range = grid.range();
    if (!range) {
      return;
    }
    if (rangeSize(range).rows > 1) {
      fill({ ...range, top: range.top + 1 }, { ...range, bottom: range.top });
    } else if (range.top > 0) {
      fill(range, { ...range, top: range.top - 1, bottom: range.top - 1 });
    }
  };

  /** The handle was dropped on `row`. */
  const fillTo = (row: number) => {
    const range = grid.range();
    const added = range && extendRows(range, row);
    if (!range || !added) {
      return;
    }
    grid.selectRange({
      ...range,
      top: Math.min(range.top, added.top),
      bottom: Math.max(range.bottom, added.bottom),
    });
    fill(added, range);
  };

  return {
    copy,
    paste,
    fillDown,
    fillTo,
  };
}

export type GridTransfer = ReturnType<typeof createTransfer>;
