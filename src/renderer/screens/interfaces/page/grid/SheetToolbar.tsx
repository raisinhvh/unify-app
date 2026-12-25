/**
 * The line over the balance sheet: finding a row by name when there are many, what can be typed, and the list of keys.
 */
import { createSignal, For, Show, type JSX } from 'solid-js';
import { Button, Icon, IconButton, Popover } from '../../../../components';
import type { Grid } from './createGrid';
import { count, type GridEdits } from './edits';
import { keyHelp, typingHelp, type KeyHelp } from './keyboard';
import { rangeSize } from './selection';

/** Fewer rows than this are found by looking. */
const filterFrom = 11;

function KeyList(props: { title: string; entries: KeyHelp[] }): JSX.Element {
  return (
    <>
      <h4 class="type-label">{props.title}</h4>
      <dl>
        <For each={props.entries}>
          {entry => (
            <div>
              <dt>{entry.keys}</dt>
              <dd>{entry.does}</dd>
            </div>
          )}
        </For>
      </dl>
    </>
  );
}

export function SheetToolbar(props: { grid: Grid; edits: GridEdits; filterRef: (input: HTMLInputElement) => void }): JSX.Element {
  const { grid } = props;
  const [helpOpen, setHelpOpen] = createSignal(false);
  const [anchor, setAnchor] = createSignal<HTMLElement>();
  const hint = (): string => {
    if (!grid.model().editable()) {
      return 'Nothing can be changed until the page\'s own file is fixed';
    }
    const range = grid.range();
    if (range && grid.several()) {
      const { rows, columns } = rangeSize(range);
      return `${count(rows * columns, 'cell')} selected. Type +10%, *1.2 or -5 to change each.`;
    }
    return 'Type to edit. Over several cells, +10%, *1.2 or -5 changes each.';
  };
  return (
    <div class="sheet-toolbar">
      <Show when={grid.rowKeys().length >= filterFrom}>
        <div class="sheet-filter">
          <Icon name="search" size={13} />
          <input
            ref={props.filterRef}
            type="text"
            aria-label="Find a row by name"
            placeholder="Find by name"
            autocomplete="off"
            spellcheck={false}
            value={grid.filter()}
            onInput={event => grid.setFilter(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key === 'Escape' && grid.filter()) {
                event.stopPropagation();
                grid.setFilter('');
              } else if ((event.key === 'Enter' || event.key === 'ArrowDown') && grid.size().rows) {
                event.preventDefault();
                grid.select({ row: 0, column: grid.position()?.column ?? 0 });
              }
            }}
          />
          <Show when={grid.filter()}>
            <IconButton icon="close" label="Show all rows" size="small" onClick={() => grid.setFilter('')} />
          </Show>
        </div>
      </Show>
      <p class="sheet-hint-text">{hint()}</p>
      <Button
        variant="ghost"
        class="sheet-keys-button"
        aria-expanded={helpOpen()}
        ref={(element: HTMLButtonElement) => {
          setAnchor(element);
        }}
        onClick={() => setHelpOpen(open => !open)}
      >
        Keys
      </Button>
      <Popover anchor={anchor()} open={helpOpen()} onClose={() => setHelpOpen(false)} placement="bottom-end" class="sheet-keys">
        <KeyList title="Type over one or more numbers" entries={typingHelp} />
        <KeyList title="Keys" entries={keyHelp} />
      </Popover>
    </div>
  );
}
