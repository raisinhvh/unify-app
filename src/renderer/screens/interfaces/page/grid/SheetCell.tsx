/**
 * One cell of the balance sheet: its value, what the file says when that differs, the reason it cannot be edited, and
 * the editor while it is open. A cell looks up its own row and column, so an edit redraws only the cells it changes.
 */
import { createMemo, onMount, Show, type JSX } from 'solid-js';
import type { EvaluatedCell } from '@engine/unify/pageScope';
import { Icon, Toggle, tooltip } from '../../../../components';
import { shownText } from './columns';
import type { Grid } from './createGrid';
import type { GridEdits } from './edits';
import type { GridKeyboard } from './keyboard';
import type { GridPointer } from './pointer';
import { rangeHas } from './selection';

export interface SheetParts {
  grid: Grid;
  edits: GridEdits;
  keyboard: GridKeyboard;
  pointer: GridPointer;
  openMenu: () => void;
}

interface SheetCellProps extends SheetParts {
  row: string;
  column: string;
  /** Index of the row, for the range. */
  rowIndex: number;
  first: boolean;
}

/** Space between the old value, the arrow and the new value. */
const changeGap = 22;
const toggleWidth = 28;

function sameCell(left: EvaluatedCell | undefined, right: EvaluatedCell | undefined): boolean {
  return left?.value === right?.value
    && left?.cell === right?.cell
    && left?.outdated === right?.outdated
    && left?.pending?.from === right?.pending?.from
    && left?.pending?.to === right?.pending?.to;
}

/** A layer over the whole cell, only there when there is something to say, so most cells need no listeners. */
function CellHint(props: { text: string }): JSX.Element {
  return <span class="sheet-hint" ref={element => tooltip(element, () => <span class="sheet-tip">{props.text}</span>, { rich: true })} />;
}

function CellInput(props: SheetParts & { label: string; right: boolean }): JSX.Element {
  let input!: HTMLInputElement;
  onMount(() => {
    input.focus({ preventScroll: true });
    if (props.grid.editor()?.mode === 'edit') {
      input.select();
    }
  });
  return (
    <input
      ref={input}
      class="sheet-input"
      classList={{ right: props.right }}
      aria-label={props.label}
      autocomplete="off"
      spellcheck={false}
      value={props.grid.editor()?.text ?? ''}
      onInput={event => {
        const text = event.currentTarget.value;
        props.grid.clearMessage();
        props.grid.setEditor(editor => editor && { ...editor, text });
      }}
      onKeyDown={props.keyboard.editorKeyDown}
      onBlur={() => {
        // Leaving the window is not leaving the cell.
        if (props.grid.editor() && document.hasFocus()) {
          props.edits.settleEditor();
        }
      }}
    />
  );
}

export function SheetCell(props: SheetCellProps): JSX.Element {
  const { grid, edits } = props;
  const ref = {
    row: props.row,
    column: props.column,
  };
  const column = createMemo(() => grid.columnsById().get(ref.column));
  const columnIndex = () => grid.locate(ref)?.column ?? 0;
  const cell = createMemo(() => grid.cellAt(ref), undefined, { equals: sameCell });
  const savedValue = createMemo(() => {
    const row = grid.savedRows().get(ref.row);
    return row?.cells[ref.column]?.value;
  });
  const show = (value: unknown): string => {
    const shown = column();
    return shown ? shownText(shown, value, cell()?.pending ? undefined : cell()?.cell) : '';
  };
  const text = createMemo(() => show(cell()?.value));
  const pending = () => cell()?.pending !== undefined;
  const outdated = () => cell()?.outdated === true;
  const calculated = () => column()?.formula !== undefined;
  const moved = createMemo(() => calculated() && cell()?.value !== savedValue() && show(savedValue()) !== text());
  /** What the file says, where the sheet shows something else. */
  const oldText = createMemo(() => (pending() || moved() ? show(savedValue()) || 'Empty' : undefined));
  const rising = () => typeof cell()?.value === 'number' && (typeof savedValue() !== 'number' || Number(cell()?.value) > Number(savedValue()));

  const isBoolean = () => typeof cell()?.value === 'boolean';
  const right = () => column()?.kind === 'number' && (typeof cell()?.value === 'number' || cell()?.value === undefined);
  const locked = createMemo(() => grid.lockedBecause(ref));
  const oldFits = createMemo(() => {
    const old = oldText();
    const measure = grid.layout.measure();
    if (old === undefined || !measure || !grid.layout.roomForChange()) {
      return false;
    }
    const room = (grid.layout.widths()[columnIndex()] ?? 0) - grid.layout.padding();
    const value = isBoolean() ? toggleWidth : measure(text(), 'value');
    return value + measure(old, 'small') + changeGap <= room + 1;
  });

  const hint = createMemo(() => {
    const note = cell()?.cell?.note;
    const old = oldText();
    const parts: string[] = [];
    if (outdated()) {
      parts.push(`The file changed. It now says ${show(savedValue())}.`);
    } else if (old !== undefined && pending()) {
      parts.push(`The file says ${old}. Press Delete to go back.`);
    } else if (old !== undefined && !oldFits()) {
      parts.push(`Was ${old}`);
    }
    if (note) {
      parts.push(note);
    }
    const raw = cell()?.cell?.raw;
    if (raw !== undefined || (!cell()?.cell && !calculated() && !props.first)) {
      parts.push(locked() ?? '');
    }
    return parts.filter(Boolean).join('\n');
  });

  const position = () => ({
    row: props.rowIndex,
    column: columnIndex(),
  });
  const isActive = createMemo(() => {
    const at = grid.position();
    return at !== undefined && at.row === props.rowIndex && at.column === columnIndex();
  });
  /** A tooltip never covers what is typed, or the message or card that is already at the cell. */
  const showsHint = () => hint() !== '' && !grid.quiet() && !(isActive() && (outdated() || grid.message() !== undefined));
  const isEntry = createMemo(() => {
    const at = grid.entry();
    return at.row === props.rowIndex && at.column === columnIndex();
  });
  const inRange = createMemo(() => {
    const range = grid.range();
    return range !== undefined && rangeHas(range, position());
  });
  /** The range or the fill preview whose edges can run along this cell. */
  const outline = createMemo(() => {
    const range = [grid.filling(), grid.range()].find(cells => cells && rangeHas(cells, position()));
    return range && {
      ...range,
      fill: range === grid.filling(),
    };
  });
  const isCorner = createMemo(() => {
    const range = grid.range();
    return range !== undefined && range.bottom === props.rowIndex && range.right === columnIndex();
  });
  const editing = createMemo(() => {
    const at = grid.editor()?.at;
    return at !== undefined && at.row === ref.row && at.column === ref.column;
  });

  return (
    <div
      role={props.first ? 'rowheader' : 'gridcell'}
      class="sheet-cell"
      classList={{
        name: props.first,
        right: right(),
        calculated: calculated(),
        locked: !calculated() && !props.first && locked() !== undefined,
        pending: pending(),
        outdated: outdated(),
        moved: moved(),
        selected: inRange() && grid.several(),
        active: isActive(),
        editing: editing(),
        'edge-top': outline()?.top === props.rowIndex,
        'edge-bottom': outline()?.bottom === props.rowIndex,
        'edge-left': outline()?.left === columnIndex(),
        'edge-right': outline()?.right === columnIndex(),
        'edge-fill': outline()?.fill === true,
      }}
      style={{ width: `var(--sheet-w${columnIndex()})` }}
      data-row={ref.row}
      data-column={ref.column}
      tabIndex={isEntry() ? 0 : -1}
      aria-colindex={columnIndex() + 1}
      aria-selected={inRange()}
      aria-readonly={locked() !== undefined}
      aria-description={hint() || undefined}
      onFocus={() => {
        if (!isActive()) {
          grid.select(position(), false, false);
        }
      }}
      onDblClick={event => {
        if (!isBoolean() && !(event.target as Element).closest('.sheet-choice, input')) {
          props.keyboard.open();
        }
      }}
    >
      <Show when={!editing()} fallback={<CellInput {...props} label={`${column()?.label} of ${grid.nameOf(ref.row)}`} right={column()?.kind === 'number'} />}>
        <Show when={showsHint()}>
          <CellHint text={hint()} />
        </Show>
        <Show when={oldFits() && oldText()}>
          <Show when={pending() && !outdated()} fallback={<span class="sheet-old">{oldText()}</span>}>
            <button
              type="button"
              class="sheet-old"
              tabIndex={-1}
              aria-label={`Go back to ${oldText()}`}
              onClick={event => {
                // The first click only selects the cell (gridBlock.css), and a double click opens the editor.
                if (event.detail < 2) {
                  edits.revert([ref]);
                }
              }}
            >
              {oldText()}
            </button>
          </Show>
        </Show>
        <Show when={moved()}>
          <Icon name={rising() ? 'arrowUp' : 'arrowDown'} size={10} class="sheet-direction" />
        </Show>
        <Show when={outdated()}>
          <Icon name="refresh" size={11} class="sheet-direction" />
        </Show>
        <Show
          when={isBoolean() && !calculated() && locked() === undefined}
          fallback={<span class="sheet-value">{text()}</span>}
        >
          <span
            class="sheet-toggle"
            ref={element => queueMicrotask(() => element.querySelector('button')?.setAttribute('tabindex', '-1'))}
          >
            <Toggle checked={cell()?.value === true} onChange={() => edits.toggle()} label={`${column()?.label} of ${grid.nameOf(ref.row)}`} />
          </span>
        </Show>
        <Show when={column()?.choices.length && isActive() && locked() === undefined}>
          <button type="button" class="sheet-choice" tabIndex={-1} aria-label="Choose" onClick={() => props.openMenu()}>
            <Icon name="chevron" size={12} />
          </button>
        </Show>
        <Show when={cell()?.cell?.note}>
          <span class="sheet-note" aria-hidden="true" />
        </Show>
      </Show>
      <Show when={isCorner() && !grid.editor() && !props.first}>
        <span class="sheet-handle" aria-hidden="true" onPointerDown={event => props.pointer.handleDown(event)} />
      </Show>
    </div>
  );
}
