/**
 * How wide a text is in the balance sheet's own font, read from a hidden sample element so it follows the design and
 * the text size. Digits count as zeros, because the sheet shows all digits equally wide.
 */
import type { Measure, TextStyle } from './columns';

/** Bolder than a value, as in gridBlock.css. */
const mediumStyles: readonly TextStyle[] = ['name', 'heading'];

/** Sizes beside the value's own; the same numbers are in gridBlock.css (`.sheet-old`, `.sheet-heading`). */
const styleSizes: Record<TextStyle, number> = {
  value: 1,
  name: 1,
  small: 0.86,
  heading: 0.92,
};

export interface SampleFont {
  size: number;
  family: string;
  weight: string;
}

export function readFont(sample: HTMLElement): SampleFont {
  const style = getComputedStyle(sample);
  return {
    size: Number.parseFloat(style.fontSize) || 12,
    family: style.fontFamily,
    weight: style.fontWeight,
  };
}

export function createMeasure(font: SampleFont): Measure {
  const context = document.createElement('canvas').getContext('2d');
  const known = new Map<string, number>();
  return (text, style) => {
    const plain = text.replace(/\d/g, '0');
    const id = `${style}:${plain}`;
    let width = known.get(id);
    if (width === undefined) {
      const size = font.size * styleSizes[style];
      if (context) {
        context.font = `${mediumStyles.includes(style) ? 500 : font.weight} ${size}px ${font.family}`;
      }
      width = context ? context.measureText(plain).width : plain.length * size * 0.6;
      known.set(id, width);
    }
    return width;
  };
}
