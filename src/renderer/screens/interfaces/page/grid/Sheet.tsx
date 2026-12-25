/**
 * The scrolling table of the balance sheet: a header that stays on top, a name column that stays on the left, group
 * lines, and only the rows that are on screen.
 */
import { createMemo, For, onMount, Show, type JSX } from 'solid-js';
import { Icon, tooltip } from '../../../../components';
import { columnGroups } from './columns';
import type { GridLine } from './order';
import { headerRow } from './selection';
import { SheetCell, type SheetParts } from './SheetCell';

function HeaderCell(props: SheetParts & { id: string; index: number }): JSX.Element {
  const { grid } = props;
  const column = createMemo(() => grid.columnsById().get(props.id));
  const sorted = () => (grid.sort()?.column === props.id ? grid.sort() : undefined);
  const direction = () => {
    const sort = sorted();
    if (!sort) {
      return 'none';
    }
    return sort.descending ? 'descending' : 'ascending';
  };
  const isAt = (at: { row: number; column: number } | undefined) => at?.row === headerRow && at.column === props.index;
  const formula = () => column()?.formula;
  return (
    <div
      role="columnheader"
      class="sheet-cell sheet-heading"
      classList={{
        name: props.index === 0,
        right: column()?.kind === 'number',
        calculated: formula() !== undefined,
        active: isAt(grid.position()),
      }}
      style={{ width: `var(--sheet-w${props.index})` }}
      data-row="#header"
      data-column={props.id}
      tabIndex={isAt(grid.entry()) ? 0 : -1}
      aria-colindex={props.index + 1}
      aria-sort={direction()}
      aria-description={formula() === undefined ? undefined : `Calculated: ${formula()}`}
      onFocus={() => {
        if (!isAt(grid.position())) {
          grid.select({ row: headerRow, column: props.index }, false, false);
        }
      }}
      onClick={() => {
        props.edits.settleEditor();
        grid.sortBy(props.id);
      }}
    >
      <Show when={!grid.quiet() && formula()}>
        <span
          class="sheet-hint"
          ref={element => tooltip(element, () => (
            <span class="sheet-tip">
              Calculated
              <span class="type-mono">{formula()}</span>
            </span>
          ), { rich: true })}
        />
      </Show>
      <Show when={sorted()}>
        {sort => <Icon name={sort().descending ? 'arrowDown' : 'arrowUp'} size={11} class="sheet-sorted" />}
      </Show>
      <span class="sheet-heading-text">{column()?.label}</span>
    </div>
  );
}

function GroupLine(props: { line: Extract<GridLine, { kind: 'group' }>; columns: number }): JSX.Element {
  return (
    <div role="gridcell" class="sheet-group" aria-colspan={props.columns}>
      <span class="sheet-group-name">{props.line.label}</span>
      <span class="sheet-group-count">{props.line.count}</span>
    </div>
  );
}

export function Sheet(props: SheetParts & { label: string }): JSX.Element {
  const { grid, pointer } = props;
  const { layout } = grid;
  let scroller!: HTMLDivElement;
  let header!: HTMLDivElement;
  let sample!: HTMLSpanElement;
  onMount(() => layout.attach({
    scroller,
    header,
    sample,
  }));

  const groups = createMemo(() => columnGroups(grid.columns()));
  const hasGroups = () => groups().some(group => group.label);
  const headerRows = () => (hasGroups() ? 2 : 1);
  const widths = createMemo(() => Object.fromEntries(layout.widths().map((width, index) => [`--sheet-w${index}`, `${width}px`])));

  const places = createMemo(() => new Map(grid.lines().map((line, index) => [line.id, { line, index }])));
  const drawn = createMemo(() => layout.drawn().map(index => grid.lines()[index].id));

  return (
    <div
      ref={scroller}
      class="sheet"
      classList={{ sideways: layout.scrolledSideways() }}
      role="grid"
      aria-label={props.label}
      aria-multiselectable="true"
      aria-rowcount={grid.lines().length + headerRows()}
      aria-colcount={grid.columnIds().length}
      style={widths()}
      onKeyDown={event => {
        grid.setQuiet(true);
        props.keyboard.cellKeyDown(event);
      }}
      onPointerMove={event => {
        if (!event.buttons && !grid.editor()) {
          grid.setQuiet(false);
        }
      }}
      onPointerDown={event => {
        // Quiet comes second: it removes the tooltip layer that was pressed, and with it the way to its cell.
        pointer.down(event);
        grid.setQuiet(true);
      }}
      onMouseDown={pointer.mouseDown}
      onClick={event => pointer.click(event as unknown as PointerEvent)}
    >
      <span ref={sample} class="sheet-sample" aria-hidden="true" />
      <div ref={header} class="sheet-header" role="rowgroup" style={{ width: `${layout.totalWidth()}px` }}>
        <Show when={hasGroups()}>
          <div role="row" class="sheet-row" aria-rowindex={1}>
            <For each={groups()}>
              {group => (
                <div
                  role={group.label ? 'columnheader' : 'presentation'}
                  class="sheet-column-group"
                  classList={{ named: Boolean(group.label), name: group.start === 0 }}
                  aria-colindex={group.start + 1}
                  aria-colspan={group.span}
                  style={{
                    width: `${layout.widths().slice(group.start, group.start + group.span).reduce((sum, width) => sum + width, 0)}px`,
                  }}
                >
                  <span>{group.label}</span>
                </div>
              )}
            </For>
          </div>
        </Show>
        <div role="row" class="sheet-row" aria-rowindex={headerRows()}>
          <For each={grid.columnIds()}>
            {(id, index) => <HeaderCell {...props} id={id} index={index()} />}
          </For>
        </div>
      </div>
      <div
        class="sheet-body"
        role="rowgroup"
        style={{
          width: `${layout.totalWidth()}px`,
          height: `${grid.lines().length * layout.rowHeight()}px`,
        }}
      >
        <For each={drawn()}>
          {id => {
            const place = () => places().get(id);
            const line = () => place()?.line;
            const groupLine = () => {
              const current = line();
              return current?.kind === 'group' ? current : undefined;
            };
            const rowLine = () => {
              const current = line();
              return current?.kind === 'row' ? current : undefined;
            };
            return (
              <div
                role="row"
                class="sheet-row sheet-line"
                classList={{ 'sheet-line-group': groupLine() !== undefined }}
                aria-rowindex={(place()?.index ?? 0) + headerRows() + 1}
                style={{ top: `${(place()?.index ?? 0) * layout.rowHeight()}px` }}
              >
                <Show when={groupLine()}>
                  {group => <GroupLine line={group()} columns={grid.columnIds().length} />}
                </Show>
                <Show when={rowLine()?.key}>
                  {key => (
                    <For each={grid.columnIds()}>
                      {(column, index) => (
                        <SheetCell {...props} row={key()} column={column} rowIndex={rowLine()?.index ?? -1} first={index() === 0} />
                      )}
                    </For>
                  )}
                </Show>
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
}
