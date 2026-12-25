/**
 * Palette token structure. Each design (./designs) ships its own dark and light palette in this shape; there is
 * no separate palette picker. Walnut's two palettes are the originals copied from Figma (root pluginData
 * `unifyThemes`).
 *
 * Every palette has the same token structure; status colours (add/del/warn) and the wood colours are shared.
 * Contrast on `bg`: text >= 7, text2 >= 4.5, text3 >= 3. `onAccent` on `accent` >= 4.5.
 *
 * Panes vs the window: panes fill with `bg`; the window behind and between them is `canvas` (darker than `bg`,
 * clearly so in light palettes), and panes are outlined with `paneBorder` (stronger than `border`) so neighbouring
 * panes don't blend into one sheet.
 */

export interface ThemeTokens {
  bg: string;
  surface: string;
  raised: string;
  hover: string;
  border: string;
  text: string;
  text2: string;
  text3: string;
  accent: string;
  accentLight: string;
  /** The window backdrop around and between panes. */
  canvas: string;
  /** A pane's outline. */
  paneBorder: string;
  /** Text and icons drawn on an `accent` fill (the primary button, toggle knobs). */
  onAccent: string;
  /** The unlit cells of the wood loaders. */
  loaderDim: string;
  /**
   * Chart series colours, given out in this fixed order. Neighbours stay apart for colour-blind readers against the
   * design's own `surface`; check a change with the dataviz skill's validate_palette.js.
   */
  'chart-1': string;
  'chart-2': string;
  'chart-3': string;
  'chart-4': string;
  'chart-5': string;
  'chart-6': string;
}

/** Light or dark. The user picks Dark, Light or System (follows the OS). */
export type Scheme = 'dark' | 'light';

/** Shared across palettes (Figma paint styles unify/add, del, warn, tints, wood). */
export const sharedTokens = {
  add: '#4CB862',
  del: '#E5534B',
  warn: '#D9A441',
  addTint: 'rgba(76, 184, 98, 0.13)',
  delTint: 'rgba(229, 83, 75, 0.13)',
  accentTint: 'rgba(201, 164, 101, 0.10)',
  walnut: '#523828',
  woodLight: '#C9A465',
  woodDark: '#8B6A35',
};
