/**
 * Where the blocks of an interface page go (docs/contracts/interface-pages.md, "Layout"). Pure: numbers in grid units
 * in, numbers in grid units out. BlockGrid.tsx draws the result.
 *
 *   placeBlocks(items, 12)                        every block's place at rest, compacted upwards
 *   arrangeBlock(start, { ...block, x, y })       the page while one block is dragged or resized over it
 *   moveByKey(start, id, 'down')                  one keyboard step (resizeByKey for Shift + arrow)
 *   changedLayouts(before, after, items)          what to save after a finished change
 *   mergeLayouts / settleLayouts                  changes that are sent but not in the file yet
 */
import { DEFAULT_SIZES, PAGE_COLUMNS, type BlockLayout, type BlockType } from '@engine/unify/interfacePage';

export type ColumnCount = 12 | 6 | 1;

export interface PlacementItem {
  id: string;
  type: BlockType;
  layout?: BlockLayout;
  /** Rows the content needs, measured. Only used for blocks that can be as tall as their content. */
  contentRows?: number;
}

export interface Placed {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Direction = 'left' | 'right' | 'up' | 'down';

/** Page widths, in px, under which the 12 columns become 6 and then 1. */
export const sixColumnWidth = 720;
export const oneColumnWidth = 440;
/** Blocks at most this wide (of 12) take half of the 6-column form. */
const halfWidth = 4;

export function columnsFor(pageWidth: number): ColumnCount {
  if (pageWidth < oneColumnWidth) {
    return 1;
  }
  return pageWidth < sixColumnWidth ? 6 : 12;
}

/** Whole rows that hold `height` px. A sliver under half a pixel does not open a new row. */
export function rowsForHeight(height: number, row: number, gap: number): number {
  return Math.max(1, Math.ceil((height + gap - 0.5) / (row + gap)));
}

export function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

/** Controls, text and stats blocks can be as tall as their content; the others have a default height. */
export function fitsContent(type: BlockType): boolean {
  return DEFAULT_SIZES[type].h === undefined;
}

function heightOf(item: PlacementItem, columns: ColumnCount): number {
  const sizes = DEFAULT_SIZES[item.type];
  const content = item.contentRows ?? sizes.minH;
  if (!fitsContent(item.type)) {
    return Math.max(1, item.layout?.h ?? sizes.h ?? sizes.minH);
  }
  if (item.layout?.h === undefined) {
    return content;
  }
  // Text wraps more in the narrow forms, so a height chosen for 12 columns may be too small there.
  return columns === PAGE_COLUMNS ? Math.max(1, item.layout.h) : Math.max(item.layout.h, content);
}

function overlapColumns(first: Placed, second: Placed): boolean {
  return first.x < second.x + second.w && second.x < first.x + first.w;
}

/** Drops the blocks upwards one after the other: each lands right under whatever is above it. */
function stack(blocks: readonly Placed[], columns: number): Placed[] {
  const bottoms = new Array<number>(columns).fill(0);
  return blocks.map(block => {
    const top = Math.max(...bottoms.slice(block.x, block.x + block.w));
    bottoms.fill(top + block.h, block.x, block.x + block.w);
    return { ...block, y: top };
  });
}

function byPlace(first: Placed, second: Placed): number {
  return first.y - second.y || first.x - second.x;
}

export function pageRows(blocks: readonly Placed[]): number {
  return blocks.reduce((rows, block) => Math.max(rows, block.y + block.h), 0);
}

function placeWide(items: readonly PlacementItem[]): Placed[] {
  const placed: Placed[] = [];
  let previous: Placed | undefined;
  for (const item of items) {
    const id = item.id;
    const h = heightOf(item, PAGE_COLUMNS);
    const w = clamp(item.layout?.w ?? DEFAULT_SIZES[item.type].w, 1, PAGE_COLUMNS);
    let block: Placed = { id, x: 0, y: pageRows(placed), w, h };
    if (item.layout) {
      block = {
        id,
        x: clamp(item.layout.x, 0, PAGE_COLUMNS - w),
        y: Math.max(0, item.layout.y),
        w,
        h,
      };
    } else if (previous && previous.x + previous.w + w <= PAGE_COLUMNS) {
      block = { id, x: previous.x + previous.w, y: previous.y, w, h };
    }
    placed.push(block);
    previous = block;
  }
  return stack([...placed].sort(byPlace), PAGE_COLUMNS);
}

/** Two small blocks in a row share it; one without a partner takes the whole width, so no hole stays beside it. */
function placeSix(items: ReadonlyMap<string, PlacementItem>, wide: readonly Placed[]): Placed[] {
  const placed: Placed[] = [];
  let index = 0;
  while (index < wide.length) {
    const block = wide[index];
    const next = wide[index + 1];
    const paired = next !== undefined && block.w <= halfWidth && next.w <= halfWidth;
    const row = paired ? [block, next] : [block];
    row.forEach((member, position) => {
      placed.push({
        id: member.id,
        x: position * 3,
        y: 0,
        w: paired ? 3 : 6,
        h: heightOf(items.get(member.id)!, 6),
      });
    });
    index += row.length;
  }
  return stack(placed, 6);
}

/** Every block's place at rest, in reading order. */
export function placeBlocks(items: readonly PlacementItem[], columns: ColumnCount): Placed[] {
  const wide = placeWide(items);
  if (columns === PAGE_COLUMNS) {
    return wide;
  }
  const byId = new Map(items.map(item => [item.id, item]));
  if (columns === 6) {
    return placeSix(byId, wide);
  }
  const single = wide.map(block => ({
    id: block.id,
    x: 0,
    y: 0,
    w: 1,
    h: heightOf(byId.get(block.id)!, 1),
  }));
  return stack(single, 1);
}

/* ---------- Moving and resizing (12 columns) ---------- */

/** The page with a direct neighbour sent to the side the moved block came from, where that makes room: a swap. */
function swapped(start: readonly Placed[], moved: Placed): Placed[][] {
  const origin = start.find(block => block.id === moved.id);
  if (!origin || origin.w !== moved.w) {
    return [];
  }
  return start.flatMap(neighbour => {
    const onRight = neighbour.x === origin.x + origin.w;
    const onLeft = neighbour.x + neighbour.w === origin.x;
    if (neighbour.y !== origin.y || (!onRight && !onLeft)) {
      return [];
    }
    const shifted = { ...neighbour, x: onRight ? origin.x : origin.x + origin.w - neighbour.w };
    if (overlapColumns(shifted, moved)) {
      return [];
    }
    return [start.map(block => (block.id === neighbour.id ? shifted : block))];
  });
}

/**
 * The page with one block moved or resized to `moved` and the others making room. `moved.y` is where the user holds
 * it; it comes back at the closest place that leaves no gap. Always pass the page as it was when the gesture began,
 * so blocks return to their places when the held block moves on.
 */
export function arrangeBlock(start: readonly Placed[], moved: Placed): Placed[] {
  const startById = new Map(start.map(block => [block.id, block]));
  const disturbanceOf = (blocks: readonly Placed[]) => blocks.reduce((total, block) => {
    const before = startById.get(block.id);
    if (!before || block.id === moved.id) {
      return total;
    }
    return total + Math.abs(block.y - before.y) + (block.x === before.x ? 0 : 1);
  }, 0);

  let best: Placed[] = [...start];
  let bestDistance = Infinity;
  let bestDisturbance = Infinity;
  for (const variant of [start, ...swapped(start, moved)]) {
    const others = variant.filter(block => block.id !== moved.id).sort(byPlace);
    for (let index = 0; index <= others.length; index += 1) {
      const candidate = stack([...others.slice(0, index), moved, ...others.slice(index)], PAGE_COLUMNS);
      const distance = Math.abs(candidate[index].y - moved.y);
      const disturbance = disturbanceOf(candidate);
      if (distance < bestDistance || (distance === bestDistance && disturbance < bestDisturbance)) {
        best = candidate;
        bestDistance = distance;
        bestDisturbance = disturbance;
      }
    }
  }
  return best.sort(byPlace);
}

export function samePlaces(first: readonly Placed[], second: readonly Placed[]): boolean {
  if (first.length !== second.length) {
    return false;
  }
  const byId = new Map(second.map(block => [block.id, block]));
  return first.every(block => {
    const other = byId.get(block.id);
    return other !== undefined && block.x === other.x && block.y === other.y && block.w === other.w && block.h === other.h;
  });
}

/** One arrow key: a column to the side, or past the next block up or down. */
export function moveByKey(start: readonly Placed[], id: string, direction: Direction): Placed[] {
  const block = start.find(candidate => candidate.id === id);
  if (!block) {
    return [...start];
  }
  if (direction === 'left' || direction === 'right') {
    const x = clamp(block.x + (direction === 'left' ? -1 : 1), 0, PAGE_COLUMNS - block.w);
    return x === block.x ? [...start] : arrangeBlock(start, { ...block, x });
  }
  const step = direction === 'up' ? -1 : 1;
  const last = pageRows(start);
  for (let y = block.y + step; y >= 0 && y <= last; y += step) {
    const next = arrangeBlock(start, { ...block, y });
    if (next.find(candidate => candidate.id === id)!.y !== block.y) {
      return next;
    }
  }
  return [...start];
}

/** One Shift + arrow key: a column wider or narrower, a row taller or shorter. */
export function resizeByKey(start: readonly Placed[], id: string, type: BlockType, direction: Direction): Placed[] {
  const block = start.find(candidate => candidate.id === id);
  if (!block) {
    return [...start];
  }
  const { minW, minH } = DEFAULT_SIZES[type];
  const widthStep = { left: -1, right: 1, up: 0, down: 0 }[direction];
  const heightStep = { left: 0, right: 0, up: -1, down: 1 }[direction];
  // A block the file made smaller than the minimum may stay so, but not shrink further.
  const w = clamp(block.w + widthStep, Math.min(minW, block.w), PAGE_COLUMNS - block.x);
  const h = Math.max(Math.min(minH, block.h), block.h + heightStep);
  return w === block.w && h === block.h ? [...start] : arrangeBlock(start, { ...block, w, h });
}

/* ---------- Saving ---------- */

export type Layouts = Record<string, BlockLayout>;

export function sameLayout(first: BlockLayout | undefined, second: BlockLayout | undefined): boolean {
  if (!first || !second) {
    return first === second;
  }
  return first.x === second.x && first.y === second.y && first.w === second.w && first.h === second.h;
}

/**
 * Layouts to save so the file says what is on screen; empty when nothing moved. Blocks the file has elsewhere than
 * they show (it left a gap, or has no layout for them) are included, because places depend on each other.
 * A height equal to the content's stays out, so the block keeps following its content.
 */
export function changedLayouts(before: readonly Placed[], after: readonly Placed[], items: readonly PlacementItem[]): Layouts {
  if (samePlaces(before, after)) {
    return {};
  }
  const result: Layouts = {};
  const beforeById = new Map(before.map(block => [block.id, block]));
  const afterById = new Map(after.map(block => [block.id, block]));
  for (const item of items) {
    const block = afterById.get(item.id);
    if (!block) {
      continue;
    }
    const resized = beforeById.get(item.id)?.h !== block.h;
    let h = resized ? block.h : item.layout?.h;
    if (resized && fitsContent(item.type) && block.h === item.contentRows) {
      h = undefined;
    }
    const layout: BlockLayout = {
      x: block.x,
      y: block.y,
      w: block.w,
      ...(h === undefined ? {} : { h }),
    };
    if (!sameLayout(layout, item.layout)) {
      result[item.id] = layout;
    }
  }
  return result;
}

/** A layout that was sent: what to show, and every value the file may still say until it has caught up. */
export interface SentLayout {
  layout: BlockLayout;
  outdated: (BlockLayout | undefined)[];
}

export type SentLayouts = Readonly<Record<string, SentLayout>>;

/** Adds a finished change. `current` is what each block's layout was (sent or from the file) before it. */
export function mergeLayouts(sent: SentLayouts, layouts: Layouts, current: (id: string) => BlockLayout | undefined): SentLayouts {
  const next: Record<string, SentLayout> = { ...sent };
  for (const [id, layout] of Object.entries(layouts)) {
    next[id] = {
      layout,
      outdated: [...(sent[id]?.outdated ?? []), current(id)],
    };
  }
  return next;
}

/** Drops what the file has caught up with, and what someone else changed in the file meanwhile. */
export function settleLayouts(sent: SentLayouts, inFile: ReadonlyMap<string, BlockLayout | undefined>): SentLayouts {
  const waiting = Object.entries(sent).filter(([id, entry]) => {
    const layout = inFile.get(id);
    return inFile.has(id)
      && !sameLayout(layout, entry.layout)
      && entry.outdated.some(old => sameLayout(old, layout));
  });
  return waiting.length === Object.keys(sent).length ? sent : Object.fromEntries(waiting);
}
