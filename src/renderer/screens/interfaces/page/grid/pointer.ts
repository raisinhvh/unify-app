/**
 * The mouse and the pen on the balance sheet: click, Shift+click, dragging a range or the fill handle, with the sheet
 * scrolling along at its edges. A finger scrolls the sheet; a tap selects.
 */
import { onCleanup } from 'solid-js';
import type { Grid } from './createGrid';
import type { GridEdits } from './edits';
import { extendRows, type Position } from './selection';
import type { GridTransfer } from './transfer';

/** Fastest scrolling while dragging outside, px per frame. */
const fastest = 24;

export function createPointer(grid: Grid, edits: GridEdits, transfer: GridTransfer) {
  let stop: (() => void) | undefined;
  onCleanup(() => stop?.());

  /** Calls `moved` with the cell under the pointer until the button is released. */
  const track = (event: PointerEvent, moved: (to: Position) => void, done: () => void) => {
    stop?.();
    let { clientX, clientY } = event;
    let frame = 0;
    let last = '';
    const update = () => {
      const to = grid.layout.pointAt(clientX, clientY);
      if (to && `${to.row}:${to.column}` !== last) {
        last = `${to.row}:${to.column}`;
        moved(to);
      }
    };
    const overshoot = (value: number, least: number, most: number): number => {
      const past = value < least ? value - least : Math.max(0, value - most);
      return Math.max(-fastest, Math.min(fastest, past / 3));
    };
    const scrollAlong = () => {
      const element = grid.layout.scroller();
      if (element) {
        const box = element.getBoundingClientRect();
        const x = overshoot(clientX, box.left, box.right);
        const y = overshoot(clientY, box.top + grid.layout.rowHeight(), box.bottom);
        if (x || y) {
          element.scrollBy(x, y);
          update();
        }
      }
      frame = requestAnimationFrame(scrollAlong);
    };
    const onMove = (next: PointerEvent) => {
      ({ clientX, clientY } = next);
      update();
    };
    const finish = (completed: boolean) => {
      stop?.();
      if (completed) {
        done();
      }
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    frame = requestAnimationFrame(scrollAlong);
    stop = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      stop = undefined;
    };
  };

  const cellUnder = (event: MouseEvent): Position | undefined => {
    const cell = (event.target as Element).closest<HTMLElement>('[data-row][data-column]');
    return cell ? grid.locate({ row: cell.dataset.row ?? '', column: cell.dataset.column ?? '' }) : undefined;
  };
  const isControl = (event: MouseEvent) => (event.target as Element).closest('input, button') !== null;

  const down = (event: PointerEvent) => {
    if (event.button !== 0 || event.pointerType === 'touch' || (event.target as Element).closest('input')) {
      return;
    }
    const cell = cellUnder(event);
    if (!cell || cell.row < 0) {
      return;
    }
    edits.settleEditor();
    const said = grid.message();
    grid.select(cell, event.shiftKey);
    if (said) {
      grid.say(said.at, said.text, said.tone);
    }
    if (!isControl(event)) {
      track(event, to => grid.select(to, true, false), () => undefined);
    }
  };

  /** Keeps the focus where `down` put it, and the browser from selecting text. */
  const mouseDown = (event: MouseEvent) => {
    if (!(event.target as Element).closest('input') && cellUnder(event)) {
      event.preventDefault();
    }
  };

  const click = (event: PointerEvent) => {
    const cell = cellUnder(event);
    if (cell && cell.row >= 0 && event.pointerType === 'touch' && !isControl(event)) {
      edits.settleEditor();
      grid.select(cell);
    }
  };

  const handleDown = (event: PointerEvent) => {
    event.stopPropagation();
    if (event.button !== 0) {
      return;
    }
    const range = grid.range();
    if (!range) {
      return;
    }
    let row = range.bottom;
    track(event, to => {
      row = to.row;
      grid.setFilling(extendRows(range, row));
    }, () => {
      grid.setFilling(undefined);
      transfer.fillTo(row);
    });
    const stopTracking = stop;
    stop = () => {
      stopTracking?.();
      stop = undefined;
      grid.setFilling(undefined);
    };
  };

  return {
    down,
    mouseDown,
    click,
    handleDown,
  };
}

export type GridPointer = ReturnType<typeof createPointer>;
