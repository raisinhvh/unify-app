/**
 * The logic of moving and resizing blocks; BlockGrid.tsx draws it.
 *
 *   startGesture(event, { scroller, onStart, onMove, onEnd })   follows one press until it is released or cancelled
 *   heldBox(grab, box, dx, dy, limits)                          the box in px that belongs to a pointer movement
 *   boxOf(place, metrics) / snapBox(grab, box, origin, ...)     from grid units to px and back
 *   createArrangement({ ... })                                  where every block is, during a change and after it
 *
 * A gesture begins after a few px, so a plain press stays a press. `onMove` gets the movement in page coordinates:
 * what the page scrolled meanwhile is included, also while it scrolls by itself near an edge. Escape, a lost pointer
 * and leaving the window cancel. One press gives at most one onStart and then exactly one onEnd.
 */
import { DEFAULT_SIZES, PAGE_COLUMNS, type BlockLayout, type BlockType } from '@engine/unify/interfacePage';
import { batch, createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from 'solid-js';
import type { PageModel } from './model';
import {
  arrangeBlock,
  changedLayouts,
  clamp,
  fitsContent,
  mergeLayouts,
  moveByKey,
  placeBlocks,
  resizeByKey,
  settleLayouts,
  type ColumnCount,
  type Direction,
  type Placed,
  type PlacementItem,
  type SentLayouts,
} from './placement';
/** What the pointer holds: the block itself, one of its edges, or its bottom right corner. */
export type Grab = 'move' | 'left' | 'right' | 'bottom' | 'corner';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GestureOptions {
  scroller: HTMLElement;
  onStart: () => void;
  /** Returns whether the block can still go lower; the page stops scrolling down when it cannot. */
  onMove: (dx: number, dy: number) => boolean;
  onEnd: (finished: boolean) => void;
}

/** How far the pointer moves before a press becomes a drag, px. */
const startDistance = 4;
/** Distance from the scroller's edge where it starts scrolling, px. */
const scrollZone = 48;
/** Speed at the very edge, px per second. */
const scrollSpeed = 900;

/** Returns a function that cancels the gesture. */
export function startGesture(press: PointerEvent, options: GestureOptions): () => void {
  const { scroller } = options;
  const handle = press.currentTarget as HTMLElement;
  const startScroll = scroller.scrollTop;
  let pointerX = press.clientX;
  let pointerY = press.clientY;
  let started = false;
  let ended = false;
  let canGoLower = true;
  let frame = 0;
  let lastFrame = 0;

  const report = () => {
    canGoLower = options.onMove(pointerX - press.clientX, pointerY - press.clientY + scroller.scrollTop - startScroll);
  };

  /** Scrolls while the pointer is near the top or bottom edge, faster the closer it is. */
  const scrollStep = (time: number) => {
    const seconds = Math.min(0.05, (time - lastFrame) / 1000);
    lastFrame = time;
    const area = scroller.getBoundingClientRect();
    const above = area.top + scrollZone - pointerY;
    const below = pointerY - (area.bottom - scrollZone);
    const depth = above > 0 ? -above : Math.max(0, below);
    const speed = clamp(depth / scrollZone, -1, 1) * scrollSpeed;
    const before = scroller.scrollTop;
    if (speed < 0 || (speed > 0 && canGoLower)) {
      // At least one px, or slow scrolling would be rounded away.
      scroller.scrollTop = before + Math.sign(speed) * Math.max(1, Math.abs(speed) * seconds);
    }
    if (scroller.scrollTop !== before) {
      report();
    }
    frame = requestAnimationFrame(scrollStep);
  };

  const swallowClick = (event: MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
  };

  const end = (finished: boolean) => {
    if (ended) {
      return;
    }
    ended = true;
    cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', release);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('blur', cancel);
    window.removeEventListener('keydown', keyDown, true);
    scroller.removeEventListener('scroll', scrolled);
    if (!started) {
      return;
    }
    if (handle.hasPointerCapture(press.pointerId)) {
      handle.releasePointerCapture(press.pointerId);
    }
    // The release of a drag is not a click on whatever is under it.
    window.addEventListener('click', swallowClick, true);
    setTimeout(() => window.removeEventListener('click', swallowClick, true));
    options.onEnd(finished);
  };

  const move = (event: PointerEvent) => {
    if (event.pointerId !== press.pointerId) {
      return;
    }
    pointerX = event.clientX;
    pointerY = event.clientY;
    if (!started) {
      if (Math.hypot(pointerX - press.clientX, pointerY - press.clientY) < startDistance) {
        return;
      }
      started = true;
      handle.setPointerCapture(press.pointerId);
      options.onStart();
      lastFrame = performance.now();
      frame = requestAnimationFrame(scrollStep);
    }
    report();
  };
  const scrolled = () => {
    if (started) {
      report();
    }
  };
  const release = (event: PointerEvent) => {
    if (event.pointerId === press.pointerId) {
      end(true);
    }
  };
  const cancel = () => end(false);
  const keyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  };

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('blur', cancel);
  window.addEventListener('keydown', keyDown, true);
  scroller.addEventListener('scroll', scrolled);
  return cancel;
}

export interface BoxLimits {
  /** Width of the page. */
  width: number;
  /** Lowest place a moved block's top may have. */
  bottom: number;
  minW: number;
  minH: number;
}

/** The box a held block has when the pointer moved by (dx, dy): 1:1, kept inside the page and above its minimum. */
export function heldBox(grab: Grab, box: Box, dx: number, dy: number, limits: BoxLimits): Box {
  if (grab === 'move') {
    return {
      ...box,
      x: clamp(box.x + dx, 0, limits.width - box.w),
      y: clamp(box.y + dy, 0, limits.bottom),
    };
  }
  if (grab === 'left') {
    const right = box.x + box.w;
    const x = clamp(box.x + dx, 0, right - limits.minW);
    return { ...box, x, w: right - x };
  }
  const wider = grab === 'right' || grab === 'corner';
  const taller = grab === 'bottom' || grab === 'corner';
  return {
    ...box,
    w: wider ? clamp(box.w + dx, limits.minW, limits.width - box.x) : box.w,
    h: taller ? Math.max(limits.minH, box.h + dy) : box.h,
  };
}

/* ---------- Grid units and px ---------- */

export interface GridMetrics {
  width: number;
  columns: ColumnCount;
  /** Height of one row and the space between blocks, px. */
  row: number;
  gap: number;
}

/** From one column's left edge to the next one's. */
export function columnStep(metrics: GridMetrics): number {
  return (metrics.width + metrics.gap) / metrics.columns;
}

/** Whole px. The edges are rounded, not the size, so blocks above each other line up. */
export function boxOf(place: Placed, metrics: GridMetrics): Box {
  const step = columnStep(metrics);
  const rowStep = metrics.row + metrics.gap;
  const x = Math.round(place.x * step);
  const y = Math.round(place.y * rowStep);
  return {
    x,
    y,
    w: Math.round((place.x + place.w) * step - metrics.gap) - x,
    h: Math.round((place.y + place.h) * rowStep - metrics.gap) - y,
  };
}

/** The smallest a block can get, in grid units. One the file made smaller may stay so. */
function smallest(origin: Placed, type: BlockType): { w: number; h: number } {
  const { minW, minH } = DEFAULT_SIZES[type];
  return {
    w: Math.min(minW, origin.w),
    h: Math.min(minH, origin.h),
  };
}

export function boxLimits(origin: Placed, type: BlockType, bottom: number, metrics: GridMetrics): BoxLimits {
  const least = smallest(origin, type);
  return {
    width: metrics.width,
    bottom,
    minW: least.w * columnStep(metrics) - metrics.gap,
    minH: least.h * (metrics.row + metrics.gap) - metrics.gap,
  };
}

/** The place in the grid closest to a held box. */
export function snapBox(grab: Grab, box: Box, origin: Placed, type: BlockType, metrics: GridMetrics): Placed {
  const step = columnStep(metrics);
  const rowStep = metrics.row + metrics.gap;
  const least = smallest(origin, type);
  if (grab === 'move') {
    return {
      ...origin,
      x: clamp(Math.round(box.x / step), 0, PAGE_COLUMNS - origin.w),
      y: Math.max(0, Math.round(box.y / rowStep)),
    };
  }
  if (grab === 'left') {
    const right = origin.x + origin.w;
    const x = clamp(Math.round(box.x / step), 0, right - least.w);
    return { ...origin, x, w: right - x };
  }
  const wider = grab === 'right' || grab === 'corner';
  const taller = grab === 'bottom' || grab === 'corner';
  return {
    ...origin,
    w: wider ? clamp(Math.round((box.w + metrics.gap) / step), least.w, PAGE_COLUMNS - origin.x) : origin.w,
    h: taller ? Math.max(least.h, Math.round((box.h + metrics.gap) / rowStep)) : origin.h,
  };
}

/* ---------- Where the blocks are ---------- */

/** A change that is not finished: the pointer holds a block, or arrow keys moved one a moment ago. */
export interface Change {
  id: string;
  by: Grab | 'keys';
  /** The page before the change, for Escape and for what to save. */
  before: Placed[];
  /** The page the block is arranged over, and its place there. */
  start: Placed[];
  moved: Placed;
  /** The block stays as tall as its content, also when a new width wraps it differently. */
  fits: boolean;
}

export interface Arrangement {
  places: Accessor<Placed[]>;
  change: Accessor<Change | undefined>;
  /** Whether a block's height comes from its content. */
  fits: (id: string) => boolean;
  hold: (id: string, grab: Grab) => void;
  /** Puts the held block somewhere else; the others make room. */
  place: (moved: Placed) => void;
  /** One arrow key; `resize` when Shift is down. */
  step: (id: string, direction: Direction, resize: boolean) => void;
  /** Ends the change and saves it, if anything moved. */
  commit: () => void;
  /** Ends the change and puts everything back. */
  revert: () => void;
}

/** Arrow keys save after this pause, ms, so a row of presses is one change of the file. */
const keyPause = 400;
/** How long a saved layout shows without the file following, ms. After that the file is right. */
const echoLimit = 8000;

export function createArrangement(options: {
  model: PageModel;
  columns: Accessor<ColumnCount>;
  /** Rows each block's content needs, by id. */
  contentRows: Accessor<Readonly<Record<string, number>>>;
}): Arrangement {
  const { model } = options;
  const [sent, setSent] = createSignal<SentLayouts>({});
  const [change, setChange] = createSignal<Change>();
  let keyTimer = 0;
  let echoTimer = 0;

  const inFile = createMemo(() => new Map(model.page().blocks.map(block => [block.id, block.layout])));
  const items = createMemo(() => model.page().blocks.map<PlacementItem>(block => ({
    id: block.id,
    type: block.type,
    layout: sent()[block.id]?.layout ?? block.layout,
    contentRows: options.contentRows()[block.id],
  })));
  const rest = createMemo(() => placeBlocks(items(), options.columns()));
  const places = createMemo(() => {
    const current = change();
    if (!current) {
      return rest();
    }
    const rows = current.fits ? options.contentRows()[current.id] : undefined;
    return arrangeBlock(current.start, { ...current.moved, h: rows ?? current.moved.h });
  });
  const itemOf = (id: string) => items().find(item => item.id === id);
  const fits = (id: string) => {
    const current = change();
    if (current?.id === id) {
      return current.fits;
    }
    const item = itemOf(id);
    return item !== undefined && fitsContent(item.type) && item.layout?.h === undefined;
  };

  const commit = () => {
    window.clearTimeout(keyTimer);
    const current = change();
    if (!current) {
      return;
    }
    const layoutsBefore = new Map<string, BlockLayout | undefined>(items().map(item => [item.id, item.layout]));
    const layouts = changedLayouts(current.before, places(), items());
    batch(() => {
      if (Object.keys(layouts).length) {
        setSent(entries => mergeLayouts(entries, layouts, id => layoutsBefore.get(id)));
        model.saveLayout(layouts);
        window.clearTimeout(echoTimer);
        echoTimer = window.setTimeout(() => setSent({}), echoLimit);
      }
      setChange(undefined);
    });
  };
  const revert = () => {
    window.clearTimeout(keyTimer);
    setChange(undefined);
  };

  createEffect(on(inFile, layouts => setSent(entries => settleLayouts(entries, layouts)), { defer: true }));
  onCleanup(() => {
    if (change()?.by === 'keys') {
      commit();
    }
    window.clearTimeout(keyTimer);
    window.clearTimeout(echoTimer);
  });

  return {
    places,
    change,
    fits,
    hold: (id, grab) => {
      commit();
      const start = rest();
      const moved = start.find(place => place.id === id);
      if (moved) {
        setChange({
          id,
          by: grab,
          before: start,
          start,
          moved,
          fits: fits(id) && grab !== 'bottom' && grab !== 'corner',
        });
      }
    },
    place: moved => setChange(current => current && { ...current, moved }),
    step: (id, direction, resize) => {
      if (change() && change()!.id !== id) {
        commit();
      }
      const item = itemOf(id);
      if (!item) {
        return;
      }
      const start = places();
      const next = resize ? resizeByKey(start, id, item.type, direction) : moveByKey(start, id, direction);
      setChange({
        id,
        by: 'keys',
        before: change()?.before ?? start,
        start: next,
        moved: next.find(place => place.id === id)!,
        fits: fits(id) && !(resize && (direction === 'up' || direction === 'down')),
      });
      window.clearTimeout(keyTimer);
      keyTimer = window.setTimeout(commit, keyPause);
    },
    commit,
    revert,
  };
}
