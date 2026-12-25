/**
 * A table of the project's own data as a spreadsheet: change numbers, see at once what the calculated columns and the
 * charts beside it do, and write the changes into the file with Apply. The parts are in page/grid/: createGrid.ts holds
 * the state, edits.ts and transfer.ts change cells, keyboard.ts and pointer.ts are the input, Sheet.tsx draws.
 */
import { createMemo, createSignal, Show, type JSX } from 'solid-js';
import type { GridBlock as GridBlockData } from '../../../../protocol';
import { Button, Menu } from '../../../../components';
import { BlockNotice } from '../BlockNotice';
import { ApplyBar } from '../grid/ApplyBar';
import { CellBubbles } from '../grid/CellBubble';
import { createGrid } from '../grid/createGrid';
import { createEdits } from '../grid/edits';
import { createKeyboard } from '../grid/keyboard';
import { createPointer } from '../grid/pointer';
import { Sheet } from '../grid/Sheet';
import { SheetToolbar } from '../grid/SheetToolbar';
import { createTransfer } from '../grid/transfer';
import type { BlockProps } from './types';
import './gridBlock.css';

const otherChoice = '#other';

function BalanceSheet(props: BlockProps<GridBlockData>): JSX.Element {
  const grid = createGrid(() => props.model, () => props.block);
  const edits = createEdits(grid);
  const transfer = createTransfer(grid, edits);
  const pointer = createPointer(grid, edits, transfer);
  const [menuAnchor, setMenuAnchor] = createSignal<HTMLElement>();
  const [menuOpen, setMenuOpen] = createSignal(false);
  let filterInput: HTMLInputElement | undefined;
  let conflictCard: HTMLElement | undefined;

  const openMenu = () => {
    grid.focusCell();
    const cell = document.activeElement;
    if (cell instanceof HTMLElement && cell.dataset.column) {
      setMenuAnchor(cell);
      setMenuOpen(true);
    }
  };
  const keyboard = createKeyboard({
    grid,
    edits,
    transfer,
    openMenu,
    openConflict: () => conflictCard?.querySelector('button')?.focus(),
    focusFilter: () => {
      if (!filterInput?.isConnected) {
        return false;
      }
      filterInput.focus();
      filterInput.select();
      return true;
    },
  });

  const menuItems = createMemo(() => {
    const ref = edits.activeRef();
    const choices = (ref && edits.columnOf(ref)?.choices) ?? [];
    const value = ref && edits.valueOf(ref);
    return [
      ...choices.map(choice => ({
        id: choice,
        label: choice,
        checked: choice === value,
      })),
      { kind: 'separator' as const },
      {
        id: otherChoice,
        label: 'Type another',
      },
    ];
  });
  const closeMenu = () => {
    setMenuOpen(false);
    // Later, because the menu takes the focus once more when its check mark moves. Not when the user clicked elsewhere.
    window.setTimeout(() => {
      if (document.activeElement?.closest('.menu')) {
        grid.focusCell();
      }
    });
  };
  const pick = (id: string) => {
    if (id === otherChoice) {
      // After the menu has given the focus back to the cell.
      window.setTimeout(() => edits.openEditor('edit'));
    } else {
      edits.choose(id);
    }
  };

  const source = () => props.model.source(props.block.source);
  const problem = () => source()?.error ?? grid.table()?.error;
  const inField = (event: Event) => (event.target as Element).closest('input, textarea') !== null;

  return (
    <div
      ref={grid.setRoot}
      class="grid-block"
      onKeyDown={event => {
        const command = (event.ctrlKey || event.metaKey) && !event.altKey;
        if (command && event.key.toLowerCase() === 's') {
          event.preventDefault();
          edits.apply();
        } else if (command && event.key.toLowerCase() === 'z' && !event.shiftKey && !inField(event)) {
          event.preventDefault();
          edits.undo();
        } else if (command && ['y', 'z'].includes(event.key.toLowerCase()) && !inField(event)) {
          event.preventDefault();
          edits.redo();
        }
      }}
      onCopy={event => {
        const text = inField(event) ? undefined : transfer.copy();
        if (text !== undefined) {
          event.preventDefault();
          event.clipboardData?.setData('text/plain', text);
        }
      }}
      onPaste={event => {
        if (!inField(event)) {
          event.preventDefault();
          transfer.paste(event.clipboardData?.getData('text/plain') ?? '');
        }
      }}
    >
      <SheetToolbar
        grid={grid}
        edits={edits}
        filterRef={input => {
          filterInput = input;
        }}
      />
      <Show when={problem()}>
        <div class="sheet-problem" role="alert">
          <span>{problem()}</span>
          <Show when={source()?.error}>
            <Button variant="text" onClick={() => props.model.refresh([props.block.source])}>
              Try again
            </Button>
          </Show>
        </div>
      </Show>
      <Sheet
        grid={grid}
        edits={edits}
        keyboard={keyboard}
        pointer={pointer}
        openMenu={openMenu}
        label={props.block.title ?? 'Balance sheet'}
      />
      <Show when={!grid.lines().length}>
        <p class="sheet-empty">No row has "{grid.filter()}" in its name</p>
      </Show>
      <CellBubbles
        grid={grid}
        edits={edits}
        conflictRef={element => {
          conflictCard = element;
        }}
      />
      <ApplyBar grid={grid} edits={edits} />
      <Menu anchor={menuAnchor()} open={menuOpen()} onClose={closeMenu} onSelect={pick} items={menuItems()} />
      <div class="sheet-announcement" role="status" aria-live="polite">{grid.announcement()}</div>
    </div>
  );
}

export function GridBlock(props: BlockProps<GridBlockData>): JSX.Element {
  const source = () => props.model.source(props.block.source);
  const rows = () => props.model.table(props.block.source)?.rows.length ?? 0;
  const retry = () => ({
    label: 'Try again',
    run: () => props.model.refresh([props.block.source]),
  });
  const error = () => source()?.error ?? props.model.table(props.block.source)?.error;
  return (
    <Show
      when={rows() > 0}
      fallback={(
        <Show when={error()} fallback={<BlockNotice text={source()?.rows ? 'This table has no rows' : 'Reading the table'} />}>
          {text => <BlockNotice text={text()} tone="error" action={retry()} />}
        </Show>
      )}
    >
      <BalanceSheet model={props.model} block={props.block} />
    </Show>
  );
}
