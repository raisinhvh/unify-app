/**
 * The shape of a creative's card in a chat. Pure and tiny, because the chat needs it before the card's code is there.
 *
 *   wide formats    the picture over the text, as wide as the card
 *   the others      the picture beside the text, no taller than `tallest`, so a tall video stays small
 */
import type { AppCard } from '@engine/apps/types';
import type { CreativeCardData } from '@engine/creatives/card';

const cardWidth = 320;
const besideWidth = 360;
const tallest = 200;
/** Leaves room for the button beside a square picture in a narrow pane. */
const widestBeside = 136;
const textHeight = 104;
const border = 2;

export interface CardShape {
  beside: boolean;
  width: number;
  height: number;
}

/** The picture's place in the card, in px. */
export function cardShape(format: Pick<CreativeCardData, 'width' | 'height'>): CardShape {
  const ratio = format.width / format.height;
  if (ratio >= 1.5) {
    const width = cardWidth - border;
    return { beside: false, width, height: Math.round(width / ratio) };
  }
  const scale = Math.min(widestBeside / format.width, tallest / format.height);
  return {
    beside: true,
    width: Math.round(format.width * scale),
    height: Math.round(format.height * scale),
  };
}

export function creativeCardSize(card: AppCard): { width: number; height: number } {
  const { beside, height } = cardShape(card.data as CreativeCardData);
  return beside
    ? { width: besideWidth, height: Math.max(height, textHeight) + border }
    : { width: cardWidth, height: height + textHeight + border };
}