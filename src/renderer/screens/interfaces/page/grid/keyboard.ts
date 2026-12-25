/**
 * The keys of the balance sheet, on a cell and in the open editor. `keyHelp` is the list the user can open; keep the
 * two together.
 */
import type { Grid } from './createGrid';
import type { GridEdits } from './edits';
import { headerRow, step, tabStep, type Direction, type Position } from './selection';
import type { GridTransfer } from './transfer';

export interface KeyHelp {
  keys: string;
  does: string;
}

export const typingHelp: KeyHelp[] = [
  { keys: '+10%', does: 'Add 10 percent' },
  { keys: '*1.2', does: 'Multiply by 1.2' },
  { keys: '-5', does: 'Take 5 away' },
  { keys: '=-5', does: 'Set to exactly -5' },
];

export const keyHelp: KeyHelp[] = [
  { keys: 'Enter or F2', does: 'Edit the cell' },
  { keys: 'Escape', does: 'Go back' },
  { keys: 'Shift+Arrows', does: 'Select a range' },
  { keys: 'Ctrl+Enter', does: 'Put what you typed in every selected cell' },
  { keys: 'Alt+Up, Alt+Down', does: 'One step up or down' },
  { keys: 'Ctrl+D', does: 'Fill down' },
  { keys: 'Ctrl+C, Ctrl+V', does: 'Copy and paste, also with Sheets and Excel' },
  { keys: 'Delete', does: 'Go back to the value in the file' },
  { keys: 'Ctrl+Z, Ctrl+Y', does: 'Undo and redo' },
  { keys: 'Ctrl+S', does: 'Apply' },
  { keys: 'Ctrl+F', does: 'Find by name' },
  { keys: 'Escape, then Tab', does: 'Leave the sheet' },
];

export interface KeyboardParts {
  grid: Grid;
  edits: GridEdits;
  transfer: GridTransfer;
  /** Opens the menu of a choice cell. */
  openMenu: () => void;
  /** Moves the focus into the card of a cell that changed in the file. */
  openConflict: () => void;
  focusFilter: () => boolean;
}

const arrows: Record<string, Direction> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

export function createKeyboard(parts: KeyboardParts) {
  const { grid, edits, transfer } = parts;
  /** Escape was the last key: Tab leaves the grid instead of moving inside it. */
  let leaving = false;

  const at = (): Position => grid.position() ?? grid.entry();
  const pageRows = () => {
    const height = grid.layout.scroller()?.clientHeight ?? 0;
    return Math.max(1, Math.floor(height / grid.layout.rowHeight()) - 3);
  };

  /** The end of the range that moves: the other corner with Shift, the active cell without. */
  const moving = (extend: boolean): Position => (extend ? grid.head() ?? at() : at());

  /** Enter: does what the cell is for. */
  const open = () => {
    const ref = edits.activeRef();
    const column = ref && edits.columnOf(ref);
    if (!ref || !column) {
      return;
    }
    if (grid.cellAt(ref)?.outdated) {
      parts.openConflict();
    } else if (typeof edits.valueOf(ref) === 'boolean') {
      edits.toggle();
    } else if (column.choices.length && edits.isOpen(ref)) {
      parts.openMenu();
    } else {
      edits.openEditor('edit');
    }
  };

  /** Ctrl or Command with a letter. False when the key is not ours. */
  const command = (event: KeyboardEvent): boolean => {
    const key = event.key.toLowerCase();
    if (key === 'z') {
      if (event.shiftKey) {
        edits.redo();
      } else {
        edits.undo();
      }
    } else if (key === 'y') {
      edits.redo();
    } else if (key === 's') {
      edits.apply();
    } else if (key === 'd') {
      transfer.fillDown();
    } else if (key === 'a') {
      const { rows, columns } = grid.size();
      if (rows && columns) {
        grid.selectRange({
          top: 0,
          left: 0,
          bottom: rows - 1,
          right: columns - 1,
        });
      }
    } else if (key === 'f') {
      return parts.focusFilter();
    } else {
      return false;
    }
    return true;
  };

  /** Moves the active cell or the range. False when the key does not move. */
  const move = (event: KeyboardEvent): boolean => {
    const far = event.ctrlKey || event.metaKey;
    const from = moving(event.shiftKey);
    const size = grid.size();
    const direction = arrows[event.key];
    if (direction) {
      const to = step(from, direction, size, far);
      grid.select(event.shiftKey ? { ...to, row: Math.max(0, to.row) } : to, event.shiftKey);
      return true;
    }
    if (event.key === 'Home' || event.key === 'End') {
      const last = event.key === 'End';
      const row = last ? size.rows - 1 : 0;
      grid.select({
        row: far ? row : from.row,
        column: last ? size.columns - 1 : 0,
      }, event.shiftKey);
      return true;
    }
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      const rows = pageRows() * (event.key === 'PageUp' ? -1 : 1);
      grid.select({ row: Math.max(0, from.row + rows), column: from.column }, event.shiftKey);
      return true;
    }
    return false;
  };

  const onHeader = (event: KeyboardEvent): boolean => {
    if (event.key === 'Enter' || event.key === ' ') {
      grid.sortBy(grid.refAt(at()).column);
      return true;
    }
    return move(event);
  };

  const onCell = (event: KeyboardEvent): boolean => {
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      edits.step(event.key === 'ArrowUp' ? 1 : -1);
      return true;
    }
    if (event.altKey) {
      return false;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.length === 1) {
      return command(event);
    }
    if (move(event)) {
      return true;
    }
    if (event.key === 'Enter' || event.key === 'F2') {
      open();
      return true;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      edits.revert();
      return true;
    }
    if (event.key.length !== 1) {
      return false;
    }
    const ref = edits.activeRef();
    const special = ref !== undefined && (typeof edits.valueOf(ref) === 'boolean' || Boolean(edits.columnOf(ref)?.choices.length));
    if (event.key === ' ' || (special && typeof edits.valueOf(ref) !== 'boolean')) {
      open();
      return true;
    }
    if (special) {
      return true;
    }
    // The editor has the focus before the browser types the letter, so the letter lands in it.
    if (edits.openEditor('replace')) {
      event.stopPropagation();
      return false;
    }
    return true;
  };

  const cellKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing || event.key === 'Shift' || event.key === 'Control' || event.key === 'Alt') {
      return;
    }
    const wasLeaving = leaving;
    leaving = false;
    if (event.key === 'Tab') {
      const from = at();
      const next = wasLeaving || from.row === headerRow ? undefined : tabStep(from, event.shiftKey, grid.size());
      if (next) {
        event.preventDefault();
        grid.select(next);
      }
      return;
    }
    if (event.key === 'Escape') {
      leaving = true;
      if (grid.message() || grid.several()) {
        event.stopPropagation();
        event.preventDefault();
        grid.clearMessage();
        grid.select(at());
      }
      grid.setAnnouncement('Press Tab to leave the sheet');
      return;
    }
    if (at().row === headerRow && !((event.ctrlKey || event.metaKey) && event.key.length === 1) ? onHeader(event) : onCell(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  /** Commits and goes on. The range stays when it was a change of several cells. */
  const commitAndMove = (direction: Direction | undefined, back = false) => {
    const from = at();
    const relative = grid.several() && /^\s*[-+*/x×−]/i.test(grid.editor()?.text ?? '');
    // A message about the result (stopped at the limit) stays readable at its cell.
    if (!edits.commitEditor() || relative || grid.message()) {
      return;
    }
    const size = grid.size();
    const next = direction ? step(from, direction, size) : tabStep(from, back, size);
    grid.select(next && next.row >= 0 ? next : from);
  };

  const editorKeyDown = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (event.isComposing) {
      return;
    }
    const direction = arrows[event.key];
    if (event.key === 'Escape') {
      event.preventDefault();
      grid.clearMessage();
      edits.closeEditor();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        edits.commitEditor(true);
      } else {
        commitAndMove(event.shiftKey ? 'up' : 'down');
      }
    } else if (event.key === 'Tab') {
      event.preventDefault();
      commitAndMove(undefined, event.shiftKey);
    } else if (direction && !event.shiftKey && !event.ctrlKey && grid.editor()?.mode === 'replace') {
      event.preventDefault();
      commitAndMove(direction);
    } else if (event.key === 'F2') {
      event.preventDefault();
      grid.setEditor(editor => editor && { ...editor, mode: editor.mode === 'edit' ? 'replace' : 'edit' });
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      edits.apply();
    }
  };

  return {
    cellKeyDown,
    editorKeyDown,
    open,
  };
}

export type GridKeyboard = ReturnType<typeof createKeyboard>;
