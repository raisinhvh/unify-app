/**
 * What gets drawn on an image, without any UI: stroke shapes, undo history and the canvas drawing itself.
 *
 * Points and widths are in image pixels, so the preview (scaled to the screen) and the saved picture (full size)
 * run the same drawStroke() and match exactly.
 */

export type MarkupTool = 'pen' | 'arrow' | 'rectangle';

export interface Point {
  x: number;
  y: number;
}

export interface Stroke {
  tool: MarkupTool;
  color: string;
  /** Line width in image pixels. */
  width: number;
  /** Pen: every point of the line. Arrow and rectangle: where the drag started and where it is now. */
  points: Point[];
}

export interface InkColor {
  name: string;
  value: string;
}

/** Ink is picture data, not interface colour: these stay the same in every theme so they read on game screenshots. */
export const inkColors: InkColor[] = [
  { name: 'Red', value: '#FF3B30' },
  { name: 'Yellow', value: '#FFD60A' },
  { name: 'Green', value: '#30D158' },
  { name: 'Blue', value: '#2F8CFF' },
  { name: 'White', value: '#FFFFFF' },
];

export interface InkSize {
  name: string;
  /** Line width as seen on screen, in CSS pixels. */
  screenWidth: number;
}

export const inkSizes: InkSize[] = [
  { name: 'Thin line', screenWidth: 3 },
  { name: 'Medium line', screenWidth: 5 },
  { name: 'Thick line', screenWidth: 10 },
];

/* ---------- History ---------- */

/** Each entry is the full list of strokes at that moment; the strokes themselves are shared between entries. */
export interface MarkupHistory {
  past: Stroke[][];
  strokes: Stroke[];
  future: Stroke[][];
}

export const emptyHistory: MarkupHistory = {
  past: [],
  strokes: [],
  future: [],
};

function changeTo(history: MarkupHistory, strokes: Stroke[]): MarkupHistory {
  return {
    past: [...history.past, history.strokes],
    strokes,
    future: [],
  };
}

export function addStroke(history: MarkupHistory, stroke: Stroke): MarkupHistory {
  return changeTo(history, [...history.strokes, stroke]);
}

/** Clearing is a step like any other, so undo brings the drawing back. */
export function clearStrokes(history: MarkupHistory): MarkupHistory {
  return history.strokes.length ? changeTo(history, []) : history;
}

export function undo(history: MarkupHistory): MarkupHistory {
  const previous = history.past[history.past.length - 1];
  if (!previous) {
    return history;
  }
  return {
    past: history.past.slice(0, -1),
    strokes: previous,
    future: [history.strokes, ...history.future],
  };
}

export function redo(history: MarkupHistory): MarkupHistory {
  const next = history.future[0];
  if (!next) {
    return history;
  }
  return {
    past: [...history.past, history.strokes],
    strokes: next,
    future: history.future.slice(1),
  };
}

/* ---------- Building a stroke ---------- */

function distance(from: Point, to: Point): number {
  return Math.hypot(to.x - from.x, to.y - from.y);
}

/** Adds a pointer position. Pen points closer than `minimumStep` to the last one are skipped (they only add jitter). */
export function extendStroke(stroke: Stroke, point: Point, minimumStep: number): void {
  if (stroke.tool !== 'pen') {
    stroke.points[1] = point;
    return;
  }
  if (distance(stroke.points[stroke.points.length - 1], point) >= minimumStep) {
    stroke.points.push(point);
  }
}

/** False for a stroke nobody could see: a click without a drag for a shape, or a line fully outside the image. */
export function isVisibleStroke(stroke: Stroke, imageWidth: number, imageHeight: number): boolean {
  const first = stroke.points[0];
  const last = stroke.points[stroke.points.length - 1];
  if (stroke.tool !== 'pen' && distance(first, last) < stroke.width) {
    return false;
  }
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const point of stroke.points) {
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  }
  const reach = stroke.width / 2;
  return right + reach > 0 && bottom + reach > 0 && left - reach < imageWidth && top - reach < imageHeight;
}

/* ---------- Drawing ---------- */

/** Freehand: curves through the midpoints between samples, so corners between pointer events round off. */
function drawPen(context: CanvasRenderingContext2D, stroke: Stroke): void {
  const { points } = stroke;
  const last = points[points.length - 1];
  context.beginPath();
  context.moveTo(points[0].x, points[0].y);
  for (let index = 1; index < points.length - 1; index += 1) {
    const point = points[index];
    const next = points[index + 1];
    context.quadraticCurveTo(point.x, point.y, (point.x + next.x) / 2, (point.y + next.y) / 2);
  }
  // Also draws a single tap: a zero-length line with round caps is a spot.
  context.lineTo(last.x, last.y);
  context.stroke();
}

const arrowHeadAngle = Math.PI / 6;

function drawArrow(context: CanvasRenderingContext2D, stroke: Stroke): void {
  const [start, end] = stroke.points;
  if (!end) {
    return;
  }
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const headLength = Math.min(stroke.width * 4.5, distance(start, end) * 0.6);
  const headPoint = (side: number): Point => ({
    x: end.x - headLength * Math.cos(angle + side * arrowHeadAngle),
    y: end.y - headLength * Math.sin(angle + side * arrowHeadAngle),
  });
  const left = headPoint(-1);
  const right = headPoint(1);
  context.beginPath();
  context.moveTo(start.x, start.y);
  context.lineTo(end.x, end.y);
  context.moveTo(left.x, left.y);
  context.lineTo(end.x, end.y);
  context.lineTo(right.x, right.y);
  context.stroke();
}

function drawRectangle(context: CanvasRenderingContext2D, stroke: Stroke): void {
  const [start, end] = stroke.points;
  if (!end) {
    return;
  }
  context.strokeRect(
    Math.min(start.x, end.x),
    Math.min(start.y, end.y),
    Math.abs(end.x - start.x),
    Math.abs(end.y - start.y),
  );
}

/** Draws one stroke in image pixels; the caller sets the context's scale. */
export function drawStroke(context: CanvasRenderingContext2D, stroke: Stroke): void {
  context.strokeStyle = stroke.color;
  context.lineWidth = stroke.width;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  if (stroke.tool === 'pen') {
    drawPen(context, stroke);
  } else if (stroke.tool === 'arrow') {
    drawArrow(context, stroke);
  } else {
    drawRectangle(context, stroke);
  }
}

/** Clears a preview canvas and draws `strokes` on it, `scale` canvas pixels per image pixel. */
export function paintStrokes(canvas: HTMLCanvasElement, strokes: Stroke[], scale: number): void {
  const context = canvas.getContext('2d');
  if (!context) {
    return;
  }
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.setTransform(scale, 0, 0, scale, 0, 0);
  for (const stroke of strokes) {
    drawStroke(context, stroke);
  }
}
