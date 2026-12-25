/**
 * Everything that changes cells of the balance sheet: typing, stepping, choosing, taking back. All of it goes through
 * the page model as pending edits; the file changes only with Apply. A change of many cells is one undo step.
 * Copy, paste and fill are in transfer.ts.
 */
import type { PageScalar } from '@engine/unify/interfacePage';
import type { CellChange } from '../model';
import { shownText, type GridColumn } from './columns';
import type { CellRef, Grid } from './createGrid';
import {
  applyChange,
  brokenLimit,
  clampTo,
  decimalsOf,
  parseTyped,
  stepFor,
  tidy,
  type Typed,
} from './input';
import { rangeCells } from './selection';

export interface RefChange {
  ref: CellRef;
  /** Undefined takes the pending edit back. */
  value: PageScalar | undefined;
}

export const count = (amount: number, noun: string): string => `${amount} ${noun}${amount === 1 ? '' : 's'}`;

export function createEdits(grid: Grid) {
  const model = grid.model;
  const activeRef = (): CellRef | undefined => {
    const at = grid.position();
    return at && at.row >= 0 ? grid.refAt(at) : undefined;
  };
  const columnOf = (ref: CellRef): GridColumn | undefined => grid.columnsById().get(ref.column);
  const valueOf = (ref: CellRef): unknown => grid.cellAt(ref)?.value;
  const isOpen = (ref: CellRef): boolean => grid.lockedBecause(ref) === undefined;
  const isNumber = (ref: CellRef): boolean => typeof valueOf(ref) === 'number' && isOpen(ref);

  const targets = (): CellRef[] => {
    const range = grid.range();
    return range ? rangeCells(range).map(grid.refAt) : [];
  };

  const send = (changes: readonly RefChange[]) => {
    const edits: CellChange[] = [];
    for (const { ref, value } of changes) {
      const field = columnOf(ref)?.field;
      if (field !== undefined) {
        edits.push({
          row: ref.row,
          field,
          value,
        });
      }
    }
    if (edits.length) {
      model().editMany(grid.sourceId(), edits);
    }
  };

  const limitText = (column: GridColumn, side: 'min' | 'max'): string => (
    side === 'min' ? `The lowest is ${shownText(column, column.min)}` : `The highest is ${shownText(column, column.max)}`
  );

  /* ---------- Changing numbers from what they are ---------- */

  /** Results outside the limits stop at the limit. */
  const changeNumbers = (next: (value: number, column: GridColumn) => number): void => {
    const changes: RefChange[] = [];
    let stopped = 0;
    let limit = '';
    for (const ref of targets().filter(isNumber)) {
      const column = columnOf(ref);
      if (!column) {
        continue;
      }
      const wanted = next(valueOf(ref) as number, column);
      const broken = brokenLimit(wanted, column);
      if (broken) {
        stopped += 1;
        limit = limitText(column, broken);
      }
      changes.push({
        ref,
        value: clampTo(wanted, column),
      });
    }
    send(changes);
    const at = activeRef();
    if (!at) {
      return;
    }
    if (!changes.length) {
      grid.say(at, grid.lockedBecause(at) ?? 'There is no number here to change');
    } else if (stopped) {
      grid.say(at, changes.length === 1 ? limit : `${count(stopped, 'cell')} stopped at the limit. ${limit}.`);
    } else {
      grid.setAnnouncement(`${count(changes.length, 'cell')} changed`);
    }
  };

  const step = (direction: 1 | -1) => changeNumbers((value, column) => {
    const size = stepFor(value, column.step);
    return tidy(value + direction * size, Math.max(decimalsOf(value), decimalsOf(size)));
  });

  /* ---------- Typing ---------- */

  const parseFor = (ref: CellRef, text: string): Typed => {
    const column = columnOf(ref);
    return parseTyped(text, {
      unit: column?.unit,
      minusSubtracts: grid.several() || (column?.min !== undefined && column.min >= 0),
    });
  };

  const openEditor = (mode: 'replace' | 'edit'): boolean => {
    const at = activeRef();
    if (!at) {
      return false;
    }
    const locked = grid.lockedBecause(at);
    // A formula or a missing value in the corner of a range does not stop `+10%` for the cells around it.
    if (locked !== undefined && !(grid.several() && targets().some(isNumber))) {
      grid.say(at, locked);
      return false;
    }
    grid.clearMessage();
    const value = valueOf(at);
    grid.setEditor({
      at,
      mode,
      text: mode === 'replace' || locked !== undefined || value === undefined || value === null ? '' : String(value),
    });
    return true;
  };

  const closeEditor = () => {
    grid.clearMessage();
    grid.setEditor(undefined);
    grid.focusCell();
  };

  /** What the bubble under the editor says while typing. */
  const preview = (): string | undefined => {
    const editor = grid.editor();
    const column = editor && columnOf(editor.at);
    if (!editor || !column || !editor.text.trim()) {
      return undefined;
    }
    const cells = targets().filter(isNumber);
    if (!cells.length) {
      return undefined;
    }
    const typed = parseFor(editor.at, editor.text);
    if (typed.kind === 'set' && cells.length > 1) {
      return `Ctrl+Enter puts it in all ${cells.length} cells`;
    }
    if (typed.kind !== 'change') {
      return undefined;
    }
    const first = cells.find(ref => ref.row === editor.at.row && ref.column === editor.at.column) ?? cells[0];
    const firstColumn = columnOf(first) ?? column;
    const value = valueOf(first) as number;
    const result = clampTo(applyChange(value, typed.change), firstColumn);
    const example = `${shownText(firstColumn, value)} to ${shownText(firstColumn, result)}`;
    return cells.length > 1 ? `${example}, and ${count(cells.length - 1, 'more cell')}` : example;
  };

  const refuse = (at: CellRef, text: string): boolean => {
    grid.say(at, text, 'error');
    return false;
  };

  const commitNumber = (at: CellRef, text: string, all: boolean): boolean => {
    const typed = parseFor(at, text);
    if (typed.kind === 'invalid') {
      return refuse(at, typed.message);
    }
    if (typed.kind === 'change') {
      closeEditor();
      changeNumbers(value => applyChange(value, typed.change));
      return true;
    }
    const refs = (all ? targets() : [at]).filter(isNumber);
    if (!refs.length) {
      return refuse(at, grid.lockedBecause(at) ?? 'This cannot be edited');
    }
    for (const ref of refs) {
      const column = columnOf(ref);
      const broken = column && brokenLimit(typed.value, column);
      if (column && broken) {
        return refuse(at, limitText(column, broken));
      }
    }
    closeEditor();
    send(refs.map(ref => ({ ref, value: typed.value })));
    return true;
  };

  /** False when the text cannot be used; the editor stays open and says why. */
  const commitEditor = (all = false): boolean => {
    const editor = grid.editor();
    if (!editor) {
      return true;
    }
    const { at, text } = editor;
    const numbers = typeof valueOf(at) === 'number' || !isOpen(at);
    if (!text.trim() && (numbers || editor.mode === 'replace')) {
      closeEditor();
      return true;
    }
    if (numbers) {
      return commitNumber(at, text, all);
    }
    closeEditor();
    const refs = all ? targets().filter(ref => isOpen(ref) && typeof valueOf(ref) === 'string') : [at];
    send(refs.map(ref => ({ ref, value: text })));
    return true;
  };

  /** Before anything else happens: keeps what was typed when it can be used, otherwise drops it and says so. */
  const settleEditor = (): void => {
    const editor = grid.editor();
    if (editor && !commitEditor()) {
      const reason = grid.message()?.text ?? '';
      grid.setEditor(undefined);
      grid.say(editor.at, `"${editor.text}" was not used. ${reason}`, 'error');
    }
  };

  /* ---------- One key ---------- */

  const toggle = () => {
    const at = activeRef();
    if (!at || typeof valueOf(at) !== 'boolean') {
      return;
    }
    const locked = grid.lockedBecause(at);
    if (locked !== undefined) {
      grid.say(at, locked);
      return;
    }
    const value = !valueOf(at);
    send(targets().filter(ref => isOpen(ref) && typeof valueOf(ref) === 'boolean').map(ref => ({ ref, value })));
  };

  /** Puts a choice from the menu into every selected cell of the column. */
  const choose = (value: string) => {
    const at = activeRef();
    send(targets().filter(ref => isOpen(ref) && ref.column === at?.column).map(ref => ({ ref, value })));
  };

  /** Takes pending edits back. Never empties a cell. */
  const revert = (refs = targets()) => {
    const changed = refs.filter(ref => grid.cellAt(ref)?.pending);
    const at = activeRef();
    if (changed.length) {
      grid.clearMessage();
      send(changed.map(ref => ({ ref, value: undefined })));
      grid.setAnnouncement(`${count(changed.length, 'cell')} back to the value in the file`);
    } else if (at) {
      grid.say(at, grid.lockedBecause(at) ?? 'Nothing to take back here. Type a value to change it.');
    }
  };

  /* ---------- The whole sheet ---------- */

  /** The file changed underneath: keep the user's value, or take the one the file has now. */
  const keepMine = (ref: CellRef) => {
    const field = columnOf(ref)?.field;
    if (field !== undefined) {
      model().keepEdit(grid.sourceId(), ref.row, field);
      grid.setAnnouncement('Your value is kept. Apply writes it.');
    }
    grid.focusCell();
  };
  const useFile = (ref: CellRef) => {
    send([{ ref, value: undefined }]);
    grid.setAnnouncement('The value in the file is used');
    grid.focusCell();
  };

  const undo = () => {
    if (model().canUndo(grid.sourceId())) {
      grid.clearMessage();
      model().undo(grid.sourceId());
      grid.setAnnouncement('Undone');
    }
  };
  const redo = () => {
    if (model().canRedo(grid.sourceId())) {
      grid.clearMessage();
      model().redo(grid.sourceId());
      grid.setAnnouncement('Done again');
    }
  };
  /** Edits whose cell changed in the file wait for an answer; without any other edit there is nothing to write. */
  const canApply = () => grid.pending().cells > grid.pending().outdated.length && model().editable();
  const apply = () => {
    if (commitEditor() && canApply()) {
      model().apply(grid.sourceId());
    }
  };

  return {
    activeRef,
    columnOf,
    valueOf,
    isOpen,
    send,
    openEditor,
    closeEditor,
    commitEditor,
    settleEditor,
    preview,
    step,
    toggle,
    choose,
    revert,
    keepMine,
    useFile,
    undo,
    redo,
    canApply,
    apply,
  };
}

export type GridEdits = ReturnType<typeof createEdits>;
