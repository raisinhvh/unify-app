/**
 * The table of blocks/TableBlock.tsx. The header stays in place, a click on a column name sorts by it (numbers high to
 * low and text A to Z first, then the other way round, then the page's own order), and text that does not fit shows
 * whole in a tooltip.
 *
 * Only the rows on screen are in the document, between two spacers, so thousands of rows scroll as easily as ten.
 */
import { createEffect, createMemo, createSignal, For, Index, on, onCleanup, onMount, Show, type JSX } from 'solid-js';
import type { TableBlock } from '../../../../protocol';
import { Icon } from '../../../../components';
import { appliedLook } from '../../../../theme';
import { formatValue } from '../format';
import { cutTooltip } from './cutTooltip';
import { barSpan, columnWidths, isNumberColumn, sortedRows, type TableRows, type TableSort } from './tableLayout';
import { fontOf, forgetWidths } from './text';

/** Height of a row in px at text scale 1, and how many rows are ready above and below the visible ones. */
const rowHeight = 28;
const overscan = 8;

function Cell(props: { text: string; numeric: boolean; bar?: { left: string; width: string } }): JSX.Element {
  let content: HTMLSpanElement | undefined;
  return (
    <td
      classList={{ numeric: props.numeric }}
      ref={element => cutTooltip(element, () => (content && content.scrollWidth > content.clientWidth ? props.text : undefined))}
    >
      <Show when={props.bar}>
        {bar => <span class="page-table-bar" style={bar()} aria-hidden="true" />}
      </Show>
      <span class="page-table-text" ref={content}>{props.text}</span>
    </td>
  );
}

export function PageTable(props: { block: TableBlock; rows: TableRows }): JSX.Element {
  let scroller!: HTMLDivElement;
  let headRow!: HTMLTableRowElement;
  const [box, setBox] = createSignal({ width: 0, height: 0 });
  const [fonts, setFonts] = createSignal({ head: '12px sans-serif', body: '12px sans-serif', scale: 1 });
  const [scrollTop, setScrollTop] = createSignal(0);
  const [sort, setSort] = createSignal<TableSort>();

  const measure = () => {
    setFonts({
      head: fontOf(headRow),
      body: fontOf(scroller),
      scale: Number.parseFloat(getComputedStyle(scroller).getPropertyValue('--text-scale')) || 1,
    });
    setBox({ width: scroller.clientWidth, height: scroller.clientHeight });
  };
  onMount(() => {
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    const fontLoaded = () => {
      forgetWidths();
      measure();
    };
    document.fonts.addEventListener('loadingdone', fontLoaded);
    onCleanup(() => {
      observer.disconnect();
      document.fonts.removeEventListener('loadingdone', fontLoaded);
    });
  });
  createEffect(on(appliedLook, measure, { defer: true }));

  const columns = () => props.block.columns;
  const numeric = createMemo(() => columns().map((column, index) => isNumberColumn(props.rows, index, column)));
  const widths = createMemo(() => columnWidths(props.rows, columns(), numeric(), fonts(), box().width));
  const tableWidth = () => widths().reduce((sum, width) => sum + width, 0);
  /** Lowest and highest value of each column with bars, zero included. */
  const ranges = createMemo(() => columns().map((column, index) => {
    if (!column.bar) {
      return undefined;
    }
    let least = 0;
    let most = 0;
    for (const row of props.rows) {
      const value = row[index];
      if (typeof value === 'number' && Number.isFinite(value)) {
        least = Math.min(least, value);
        most = Math.max(most, value);
      }
    }
    return { least, most };
  }));

  const ordered = createMemo(() => sortedRows(props.rows, sort()));
  const line = () => Math.round(rowHeight * fonts().scale);
  const visibleRows = () => Math.ceil(box().height / line());
  const first = createMemo(() => {
    const last = Math.max(0, ordered().length - visibleRows());
    return Math.max(0, Math.min(last, Math.floor(scrollTop() / line())) - overscan);
  });
  const shown = createMemo(() => ordered().slice(first(), first() + visibleRows() + 2 * overscan));
  const below = () => Math.max(0, ordered().length - first() - shown().length);

  const sortBy = (column: number) => {
    const startsDescending = numeric()[column];
    const current = sort();
    if (current?.column !== column) {
      setSort({ column, descending: startsDescending });
    } else if (current.descending === startsDescending) {
      setSort({ column, descending: !startsDescending });
    } else {
      setSort(undefined);
    }
    scroller.scrollTop = 0;
  };
  // A column that is gone cannot stay sorted.
  createEffect(on(() => columns().length, count => {
    if ((sort()?.column ?? 0) >= count) {
      setSort(undefined);
    }
  }));
  const direction = (column: number) => {
    const current = sort();
    if (current?.column !== column) {
      return undefined;
    }
    return current.descending ? 'descending' : 'ascending';
  };
  /** The current direction, or the one a click gives. */
  const arrow = (column: number) => {
    const shownDirection = direction(column) ?? (numeric()[column] ? 'descending' : 'ascending');
    return shownDirection === 'descending' ? 'arrowDown' : 'arrowUp';
  };

  const Spacer = (spacer: { rows: number }) => (
    <Show when={spacer.rows > 0}>
      <tr class="page-table-spacer" aria-hidden="true">
        <td colSpan={columns().length} style={{ height: `${spacer.rows * line()}px` }} />
      </tr>
    </Show>
  );

  return (
    <div
      ref={scroller}
      class="page-table-scroll"
      tabIndex={0}
      role="region"
      aria-label={props.block.title ?? 'Table'}
      onScroll={event => setScrollTop(event.currentTarget.scrollTop)}
    >
      <table
        class="page-table"
        style={{ width: `${tableWidth()}px`, '--table-line': `${line()}px` }}
        aria-rowcount={ordered().length + 1}
      >
        <colgroup>
          <Index each={widths()}>{width => <col style={{ width: `${width()}px` }} />}</Index>
        </colgroup>
        <thead>
          <tr ref={headRow} class="type-label" aria-rowindex={1}>
            <For each={columns()}>
              {(column, index) => (
                <th
                  scope="col"
                  classList={{ numeric: numeric()[index()], sorted: direction(index()) !== undefined }}
                  aria-sort={direction(index()) ?? 'none'}
                >
                  <button type="button" class="page-table-sort" onClick={() => sortBy(index())}>
                    <span class="page-table-name">{column.label}</span>
                    <Icon name={arrow(index())} size={10} />
                  </button>
                </th>
              )}
            </For>
          </tr>
        </thead>
        <tbody>
          <Spacer rows={first()} />
          <Index each={shown()}>
            {(row, offset) => (
              <tr class="page-table-row" aria-rowindex={first() + offset + 2}>
                <Index each={columns()}>
                  {(column, index) => {
                    const bar = () => {
                      const range = ranges()[index];
                      return range && barSpan(row()[index], range.least, range.most);
                    };
                    return <Cell text={formatValue(row()[index], column())} numeric={numeric()[index]} bar={bar()} />;
                  }}
                </Index>
              </tr>
            )}
          </Index>
          <Spacer rows={below()} />
        </tbody>
      </table>
    </div>
  );
}
