/**
 * Text measuring for chart labels, so they are thinned and cut before they are drawn and never overlap or clip.
 */
let context: CanvasRenderingContext2D | null | undefined;
const widths = new Map<string, number>();
const cacheLimit = 4000;

/** The CSS font of an element, for `textWidth`. */
export function fontOf(element: Element): string {
  const style = getComputedStyle(element);
  return `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
}

export function textWidth(text: string, font: string): number {
  // Numbers are drawn with figures of one width, which a canvas cannot measure: a 1 is as wide as a 0.
  const measured = text.replaceAll('1', '0');
  const key = `${font}|${measured}`;
  const known = widths.get(key);
  if (known !== undefined) {
    return known;
  }
  context ??= document.createElement('canvas').getContext('2d');
  if (!context) {
    return text.length * 7;
  }
  context.font = font;
  const width = context.measureText(measured).width;
  if (widths.size > cacheLimit) {
    widths.clear();
  }
  widths.set(key, width);
  return width;
}

/** Widths measured before a font finished loading are wrong; the chart frame calls this once it has. */
export function forgetWidths(): void {
  widths.clear();
}

/** The text, cut with an ellipsis where it would be wider than `room`. */
export function fitText(text: string, room: number, font: string): string {
  if (textWidth(text, font) <= room) {
    return text;
  }
  let low = 0;
  let high = text.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (textWidth(`${text.slice(0, middle).trimEnd()}…`, font) <= room) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low ? `${text.slice(0, low).trimEnd()}…` : '';
}

export interface AxisLabel {
  /** Middle of the text, moved inwards at the edges. */
  x: number;
  text: string;
}

export interface LabelTick {
  at: number;
  text: string;
}

const labelGap = 10;

/**
 * Places labels along a horizontal axis: every nth, so that none touch, moved inwards at both ends. Where the space
 * between ticks is at least `cutFrom`, a long label is cut to it instead of dropping its neighbours.
 */
export function placeLabels(ticks: readonly LabelTick[], left: number, right: number, font: string, cutFrom = Infinity): AxisLabel[] {
  const spacing = ticks.length > 1 ? Math.abs(ticks[1].at - ticks[0].at) : right - left;
  for (let every = 1; every <= Math.max(1, ticks.length); every++) {
    const cut = spacing * every >= cutFrom;
    const room = Math.min(right - left, cut ? spacing * every - labelGap : Infinity);
    const labels = placeEvery(ticks, every, room, left, right, font);
    if (labels) {
      return labels;
    }
  }
  return [];
}

function placeEvery(
  ticks: readonly LabelTick[],
  every: number,
  room: number,
  left: number,
  right: number,
  font: string,
): AxisLabel[] | undefined {
  const labels: AxisLabel[] = [];
  let end = -Infinity;
  for (let index = 0; index < ticks.length; index += every) {
    const tick = ticks[index];
    const text = fitText(tick.text, room, font);
    const half = textWidth(text, font) / 2;
    const x = Math.max(left + half, Math.min(right - half, tick.at));
    if (x - half < end + labelGap - 1) {
      return undefined;
    }
    if (text) {
      labels.push({ x, text });
      end = x + half;
    }
  }
  return labels;
}
