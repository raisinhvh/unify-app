/**
 * Placing layers with the pointer: everything is in pixels of the format, around the middle of the layer. Pure, so the
 * editor only has to turn pointer positions into format pixels.
 */
import type { Layer, LayerCrop, LayerPlacement } from '@engine/creatives/picture';

export interface Point {
  x: number;
  y: number;
}

/** Which sides a handle moves: -1 left or top, 1 right or bottom, 0 neither. */
export interface Handle {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}

export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Lines something can snap to, and the ones it did snap to. */
export interface Lines {
  x: number[];
  y: number[];
}

const smallest = 4;
const radians = (degrees: number): number => degrees * Math.PI / 180;

function turn(point: Point, degrees: number): Point {
  const cos = Math.cos(radians(degrees));
  const sin = Math.sin(radians(degrees));
  return { x: point.x * cos - point.y * sin, y: point.x * sin + point.y * cos };
}

/** The point as seen from an upright layer, with 0,0 in its middle. */
export function toLocal(placement: LayerPlacement, point: Point): Point {
  return turn({ x: point.x - placement.x, y: point.y - placement.y }, -placement.rotation);
}

export function fromLocal(placement: LayerPlacement, local: Point): Point {
  const turned = turn(local, placement.rotation);
  return { x: placement.x + turned.x, y: placement.y + turned.y };
}

export function isInside(placement: LayerPlacement, point: Point, slack = 0): boolean {
  const local = toLocal(placement, point);
  return Math.abs(local.x) <= placement.width / 2 + slack && Math.abs(local.y) <= placement.height / 2 + slack;
}

/** The upright box round a turned layer. */
export function boundsOf(placement: LayerPlacement): Bounds {
  const cos = Math.abs(Math.cos(radians(placement.rotation)));
  const sin = Math.abs(Math.sin(radians(placement.rotation)));
  const halfWidth = (placement.width * cos + placement.height * sin) / 2;
  const halfHeight = (placement.width * sin + placement.height * cos) / 2;
  return {
    left: placement.x - halfWidth,
    top: placement.y - halfHeight,
    right: placement.x + halfWidth,
    bottom: placement.y + halfHeight,
  };
}

/** The side opposite the handle stays where it is. */
function resized(start: LayerPlacement, handle: Handle, width: number, height: number): LayerPlacement {
  const middle = fromLocal(start, {
    x: handle.x * (width - start.width) / 2,
    y: handle.y * (height - start.height) / 2,
  });
  return { ...start, x: middle.x, y: middle.y, width, height };
}

export function resize(start: LayerPlacement, handle: Handle, point: Point, keepShape: boolean): LayerPlacement {
  const local = toLocal(start, point);
  let width = handle.x ? handle.x * local.x + start.width / 2 : start.width;
  let height = handle.y ? handle.y * local.y + start.height / 2 : start.height;
  if (keepShape && handle.x && handle.y) {
    // The pointer's place along the diagonal, so the corner follows it smoothly from any direction.
    const scale = Math.max(
      smallest / Math.min(start.width, start.height),
      (width * start.width + height * start.height) / (start.width ** 2 + start.height ** 2),
    );
    width = start.width * scale;
    height = start.height * scale;
  }
  return resized(start, handle, Math.max(smallest, width), Math.max(smallest, height));
}

export function rotate(start: LayerPlacement, from: Point, to: Point, steps: boolean): LayerPlacement {
  const angle = (point: Point) => Math.atan2(point.y - start.y, point.x - start.x) * 180 / Math.PI;
  const turned = start.rotation + angle(to) - angle(from);
  const rotation = steps ? Math.round(turned / 15) * 15 : Math.round(turned * 10) / 10;
  return { ...start, rotation: ((rotation + 180) % 360 + 360) % 360 - 180 };
}

/* Cropping --------------------------------------------------------------------------------------------------- */

/** The place the whole source would have if nothing were cut away. */
export function uncropped(layer: Pick<Layer, 'placement' | 'crop'>): LayerPlacement {
  const { placement, crop } = layer;
  const width = placement.width / (1 - crop.left - crop.right);
  const height = placement.height / (1 - crop.top - crop.bottom);
  const middle = fromLocal(placement, {
    x: (crop.right - crop.left) / 2 * width * (placement.flip ? -1 : 1),
    y: (crop.bottom - crop.top) / 2 * height,
  });
  return { ...placement, x: middle.x, y: middle.y, width, height };
}

export function crop(
  layer: Pick<Layer, 'placement' | 'crop'>,
  handle: Handle,
  point: Point,
): { placement: LayerPlacement; crop: LayerCrop } {
  const full = uncropped(layer);
  const local = toLocal(full, point);
  const mirrored = layer.placement.flip;
  // As seen on screen: a mirrored layer shows the right side of its source on the left.
  const sides = {
    left: mirrored ? layer.crop.right : layer.crop.left,
    right: mirrored ? layer.crop.left : layer.crop.right,
    top: layer.crop.top,
    bottom: layer.crop.bottom,
  };
  const leastX = Math.min(0.5, 8 / full.width);
  const leastY = Math.min(0.5, 8 / full.height);
  const clamp = (value: number, most: number) => Math.max(0, Math.min(most, value));
  if (handle.x < 0) sides.left = clamp(local.x / full.width + 0.5, 1 - sides.right - leastX);
  if (handle.x > 0) sides.right = clamp(0.5 - local.x / full.width, 1 - sides.left - leastX);
  if (handle.y < 0) sides.top = clamp(local.y / full.height + 0.5, 1 - sides.bottom - leastY);
  if (handle.y > 0) sides.bottom = clamp(0.5 - local.y / full.height, 1 - sides.top - leastY);
  const middle = fromLocal(full, {
    x: (sides.left - sides.right) / 2 * full.width,
    y: (sides.top - sides.bottom) / 2 * full.height,
  });
  return {
    placement: {
      ...layer.placement,
      x: middle.x,
      y: middle.y,
      width: full.width * (1 - sides.left - sides.right),
      height: full.height * (1 - sides.top - sides.bottom),
    },
    crop: {
      left: mirrored ? sides.right : sides.left,
      right: mirrored ? sides.left : sides.right,
      top: sides.top,
      bottom: sides.bottom,
    },
  };
}

/* Snapping --------------------------------------------------------------------------------------------------- */

/** The middle and edges of the frame and of the other layers. */
export function snapLines(format: { width: number; height: number }, others: readonly LayerPlacement[]): Lines {
  const lines: Lines = {
    x: [0, format.width / 2, format.width],
    y: [0, format.height / 2, format.height],
  };
  for (const placement of others) {
    const { left, top, right, bottom } = boundsOf(placement);
    lines.x.push(left, placement.x, right);
    lines.y.push(top, placement.y, bottom);
  }
  return lines;
}

/** The smallest shift that puts one of `places` on a line. */
function nearest(places: readonly number[], lines: readonly number[], reach: number): { shift: number; line: number } | undefined {
  let best: { shift: number; line: number } | undefined;
  for (const place of places) {
    for (const line of lines) {
      const shift = line - place;
      if (Math.abs(shift) <= reach && (!best || Math.abs(shift) < Math.abs(best.shift))) best = { shift, line };
    }
  }
  return best;
}

export function snapMove(placement: LayerPlacement, lines: Lines, reach: number): { placement: LayerPlacement; guides: Lines } {
  const { left, top, right, bottom } = boundsOf(placement);
  const x = nearest([placement.x, left, right], lines.x, reach);
  const y = nearest([placement.y, top, bottom], lines.y, reach);
  return {
    placement: {
      ...placement,
      x: placement.x + (x?.shift ?? 0),
      y: placement.y + (y?.shift ?? 0),
    },
    guides: { x: x ? [x.line] : [], y: y ? [y.line] : [] },
  };
}

/** Only for upright layers: the side being dragged lands on a line. */
export function snapResize(
  start: LayerPlacement,
  placement: LayerPlacement,
  handle: Handle,
  lines: Lines,
  reach: number,
  keepShape: boolean,
): { placement: LayerPlacement; guides: Lines } {
  const none: Lines = { x: [], y: [] };
  if (placement.rotation) return { placement, guides: none };
  const edgeX = placement.x + handle.x * placement.width / 2;
  const edgeY = placement.y + handle.y * placement.height / 2;
  let x = handle.x ? nearest([edgeX], lines.x, reach) : undefined;
  let y = handle.y ? nearest([edgeY], lines.y, reach) : undefined;
  if (!x && !y) return { placement, guides: none };
  let width = placement.width + (x?.shift ?? 0) * handle.x;
  let height = placement.height + (y?.shift ?? 0) * handle.y;
  if (keepShape && handle.x && handle.y) {
    // One side decides, the other follows the shape.
    if (x && y && Math.abs(y.shift) < Math.abs(x.shift)) x = undefined;
    else if (x) y = undefined;
    if (x) height = width * start.height / start.width;
    else width = height * start.width / start.height;
  }
  if (width < smallest || height < smallest) return { placement, guides: none };
  return {
    placement: resized(start, handle, width, height),
    guides: { x: x ? [x.line] : [], y: y ? [y.line] : [] },
  };
}
