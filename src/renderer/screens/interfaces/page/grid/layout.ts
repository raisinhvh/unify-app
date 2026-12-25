/**
 * Where everything in the balance sheet is: column widths, which lines are on screen (only those are drawn), scrolling
 * a cell into view, and which cell is under the pointer. All lines have the same height, read from the style sheet.
 */
import { batch, createMemo, createSignal, onCleanup, untrack, type Accessor } from 'solid-js';
import type { EvaluatedRow } from '@engine/unify/pageScope';
import { fitWidths, naturalWidth, type GridColumn, type Measure } from './columns';
import { createMeasure, readFont } from './measure';
import type { GridLine } from './order';
import type { Position } from './selection';

export interface LayoutSource {
  columns: Accessor<GridColumn[]>;
  rows: Accessor<readonly EvaluatedRow[]>;
  savedRows: Accessor<readonly EvaluatedRow[]>;
  lines: Accessor<GridLine[]>;
  /** Line indexes that stay drawn even when they are scrolled out, because they hold the focus. */
  keptLine: Accessor<number | undefined>;
}

/** Relative to the sheet's root element. */
export interface CellBox {
  left: number;
  top: number;
  width: number;
  height: number;
  /** False while the cell is scrolled out or behind the header or the name column. */
  visible: boolean;
}

interface Metrics {
  width: number;
  height: number;
  rowHeight: number;
  headerHeight: number;
  padding: number;
  measure: Measure;
  fontKey: string;
}

const extraLines = 6;
/** Below this width an old value shows on hover instead of beside the new one. */
const narrowWidth = 560;
const nameShare = 0.42;

export function createLayout(source: LayoutSource) {
  const [scroller, setScroller] = createSignal<HTMLElement>();
  const [scrollTop, setScrollTop] = createSignal(0);
  const [scrollLeft, setScrollLeft] = createSignal(0);
  const [metrics, setMetrics] = createSignal<Metrics>();
  let header: HTMLElement | undefined;
  let sample: HTMLElement | undefined;

  /** Reads both before setting one: setting draws rows, and reading after that would make the browser lay out twice. */
  const readScroll = (element: HTMLElement) => {
    const { scrollTop: top, scrollLeft: left } = element;
    batch(() => {
      setScrollTop(top);
      setScrollLeft(left);
    });
  };

  const measureAll = () => {
    const element = untrack(scroller);
    if (!element || !header || !sample) {
      return;
    }
    const font = readFont(sample);
    const fontKey = `${font.weight} ${font.size} ${font.family}`;
    const before = untrack(metrics);
    setMetrics({
      width: element.clientWidth,
      height: element.clientHeight,
      rowHeight: sample.offsetHeight || 28,
      headerHeight: header.offsetHeight,
      padding: 2 * (Number.parseFloat(getComputedStyle(sample).paddingLeft) || 8),
      measure: before?.fontKey === fontKey ? before.measure : createMeasure(font),
      fontKey,
    });
  };

  /** Call once from onMount, when the three elements exist. */
  const attach = (elements: { scroller: HTMLElement; header: HTMLElement; sample: HTMLElement }) => {
    ({ header, sample } = elements);
    setScroller(elements.scroller);
    measureAll();
    const sizes = new ResizeObserver(measureAll);
    Object.values(elements).forEach(element => sizes.observe(element));
    // Another design or text size changes the font without changing any size here.
    const design = new MutationObserver(measureAll);
    design.observe(document.documentElement, { attributes: true });
    const fontsLoaded = () => {
      setMetrics(before => (before ? { ...before, fontKey: '' } : before));
      measureAll();
    };
    document.fonts.addEventListener('loadingdone', fontsLoaded);
    const onScroll = () => readScroll(elements.scroller);
    elements.scroller.addEventListener('scroll', onScroll, { passive: true });
    onCleanup(() => {
      sizes.disconnect();
      design.disconnect();
      document.fonts.removeEventListener('loadingdone', fontsLoaded);
      elements.scroller.removeEventListener('scroll', onScroll);
    });
  };

  const rowHeight = () => metrics()?.rowHeight ?? 28;
  const padding = () => metrics()?.padding ?? 16;
  const viewWidth = createMemo(() => metrics()?.width ?? 0);
  const viewHeight = createMemo(() => metrics()?.height ?? 0);
  const headerHeight = createMemo(() => metrics()?.headerHeight ?? 0);
  const measure = createMemo(() => metrics()?.measure);
  const roomForChange = createMemo(() => viewWidth() >= narrowWidth);

  /* ---------- Columns ---------- */

  interface Natural {
    key: unknown;
    room: boolean;
    widths: Map<string, number>;
  }

  /** Columns only grow, so typing never makes the sheet jump back and forth. */
  const natural = createMemo<Natural>(before => {
    const measureText = measure();
    const room = roomForChange();
    const widths = new Map<string, number>();
    if (!measureText) {
      return {
        key: undefined,
        room,
        widths,
      };
    }
    const same = before.key === measureText && before.room === room;
    for (const column of source.columns()) {
      const width = naturalWidth(column, source.rows(), source.savedRows(), {
        measure: measureText,
        padding: padding(),
        gap: 22,
        roomForChange: room,
        least: column.kind === 'boolean' ? 52 : 44,
        most: column.kind === 'number' ? 220 : 240,
      });
      widths.set(column.id, Math.max(width, same ? before.widths.get(column.id) ?? 0 : 0));
    }
    return {
      key: measureText,
      room,
      widths,
    };
  }, { key: undefined, room: false, widths: new Map() });

  const widths = createMemo(() => {
    const available = viewWidth();
    const all = source.columns().map(column => natural().widths.get(column.id) ?? 64);
    if (all.length > 1 && available) {
      all[0] = Math.min(all[0], Math.max(72, Math.floor(available * nameShare)));
    }
    return fitWidths(all, available);
  }, [], { equals: (left, right) => left.length === right.length && left.every((width, index) => width === right[index]) });

  const offsets = createMemo(() => {
    let next = 0;
    return widths().map(width => {
      const offset = next;
      next += width;
      return offset;
    });
  });
  const totalWidth = createMemo(() => widths().reduce((sum, width) => sum + width, 0));

  /* ---------- Lines ---------- */

  const lineOfRow = createMemo(() => {
    const places: number[] = [];
    source.lines().forEach((line, index) => {
      if (line.kind === 'row') {
        places[line.index] = index;
      }
    });
    return places;
  });
  const firstLine = createMemo(() => Math.max(0, Math.floor(scrollTop() / rowHeight()) - extraLines));
  const lastLine = createMemo(() => Math.ceil((scrollTop() + viewHeight()) / rowHeight()) + extraLines);
  /** Indexes into `lines` that are drawn, in order. */
  const drawn = createMemo(() => {
    const count = source.lines().length;
    const from = Math.min(firstLine(), Math.max(0, count - 1));
    const to = Math.min(lastLine(), count - 1);
    const indexes = Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => from + index);
    const kept = source.keptLine();
    if (kept !== undefined && kept < from) {
      indexes.unshift(kept);
    } else if (kept !== undefined && kept > to) {
      indexes.push(kept);
    }
    return indexes;
  });

  const reveal = ({ row, column }: Position) => {
    const element = scroller();
    if (!element) {
      return;
    }
    const line = lineOfRow()[row];
    if (row >= 0 && line !== undefined) {
      const height = rowHeight();
      // The heading of a group comes into view with its first row.
      const top = (source.lines()[line - 1]?.kind === 'group' ? line - 1 : line) * height;
      const bottom = (line + 1) * height;
      const room = element.clientHeight - headerHeight();
      if (top < element.scrollTop) {
        element.scrollTop = top;
      } else if (bottom > element.scrollTop + room) {
        element.scrollTop = bottom - room;
      }
    }
    if (column > 0) {
      const left = offsets()[column] - widths()[0];
      const right = offsets()[column] + widths()[column] - element.clientWidth;
      if (left < element.scrollLeft) {
        element.scrollLeft = left;
      } else if (right > element.scrollLeft) {
        element.scrollLeft = Math.min(left, right);
      }
    }
    readScroll(element);
  };

  /** After the sheet got shorter: brings a row back that was in view before. Never scrolls sideways or from afar. */
  const keepRow = (row: number, heightBefore: number) => {
    const line = lineOfRow()[row];
    if (line === undefined) {
      return;
    }
    const top = line * rowHeight() - scrollTop();
    const bottom = top + rowHeight() + headerHeight();
    if (top >= 0 && bottom <= heightBefore + 1) {
      reveal({ row, column: 0 });
    }
  };

  /** The row and column nearest to a point on the screen, also when it is outside the sheet. */
  const pointAt = (clientX: number, clientY: number): Position | undefined => {
    const element = scroller();
    const lines = source.lines();
    if (!element || !lines.length) {
      return undefined;
    }
    const box = element.getBoundingClientRect();
    const x = clientX - box.left;
    const y = clientY - box.top - headerHeight() + element.scrollTop;
    let line = Math.max(0, Math.min(lines.length - 1, Math.floor(y / rowHeight())));
    // A group's heading stands for the row under it.
    while (line < lines.length - 1 && lines[line].kind === 'group') {
      line += 1;
    }
    const found = lines[line];
    if (found.kind !== 'row') {
      return undefined;
    }
    const places = offsets();
    const along = x < widths()[0] && element.scrollLeft > 0 ? x : x + element.scrollLeft;
    let column = places.length - 1;
    while (column > 0 && places[column] > along) {
      column -= 1;
    }
    return {
      row: found.index,
      column,
    };
  };

  const boxOf = ({ row, column }: Position): CellBox | undefined => {
    const element = scroller();
    const line = lineOfRow()[row];
    if (!element || line === undefined || offsets()[column] === undefined) {
      return undefined;
    }
    const nameWidth = widths()[0];
    const left = column === 0 ? 0 : offsets()[column] - scrollLeft();
    const top = headerHeight() + line * rowHeight() - scrollTop();
    const width = widths()[column];
    return {
      left,
      top: top + element.offsetTop,
      width,
      height: rowHeight(),
      visible: top >= headerHeight() - 1
        && top + rowHeight() <= viewHeight() + 1
        && (column === 0 || left + width > nameWidth)
        && left < viewWidth(),
    };
  };

  return {
    attach,
    scroller,
    rowHeight,
    padding,
    measure,
    roomForChange,
    viewWidth,
    viewHeight,
    widths,
    offsets,
    totalWidth,
    lineOfRow,
    drawn,
    reveal,
    keepRow,
    pointAt,
    boxOf,
    scrolledSideways: createMemo(() => scrollLeft() > 0),
  };
}

export type GridLayout = ReturnType<typeof createLayout>;
