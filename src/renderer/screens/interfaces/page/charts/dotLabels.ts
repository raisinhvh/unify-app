/**
 * Names beside the dots of a scatter chart: to the right, left, above or below, wherever they touch no other dot, name
 * or edge. A name without such a place is left out; the tooltip still has it.
 */
import { textWidth } from './text';

export interface DotLabel {
  dx: number;
  dy: number;
  anchor: 'start' | 'middle' | 'end';
}

export interface LabelArea {
  left: number;
  right: number;
  top: number;
  bottom: number;
  radius: number;
  line: number;
  font: string;
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function touches(a: Box, b: Box): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/** A name longer than this would cover the plot. */
const widestName = 140;

export function placeDotLabels(dots: readonly { x: number; y: number; name: string }[], area: LabelArea): (DotLabel | undefined)[] {
  const { radius, line } = area;
  const taken: Box[] = dots.map(dot => ({
    left: dot.x - radius - 1,
    right: dot.x + radius + 1,
    top: dot.y - radius - 1,
    bottom: dot.y + radius + 1,
  }));
  const beside = radius + 5;
  const over = radius + line * 0.55;
  const places: DotLabel[] = [
    { dx: beside, dy: 0, anchor: 'start' },
    { dx: -beside, dy: 0, anchor: 'end' },
    { dx: 0, dy: -over, anchor: 'middle' },
    { dx: 0, dy: over, anchor: 'middle' },
  ];
  const share = { start: 0, middle: 0.5, end: 1 };
  return dots.map(dot => {
    const width = textWidth(dot.name, area.font);
    if (!dot.name || width > widestName) {
      return undefined;
    }
    return places.find(place => {
      const start = dot.x + place.dx - width * share[place.anchor];
      const box: Box = {
        left: start - 3,
        right: start + width + 3,
        top: dot.y + place.dy - line * 0.42,
        bottom: dot.y + place.dy + line * 0.42,
      };
      const inside = box.left >= area.left && box.right <= area.right && box.top >= area.top && box.bottom <= area.bottom;
      if (!inside || taken.some(other => touches(box, other))) {
        return false;
      }
      taken.push(box);
      return true;
    });
  });
}
