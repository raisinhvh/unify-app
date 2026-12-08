/**
 * Design contract. A design is the whole look: its own colours (a dark and a light palette in the ThemeTokens
 * shape, ../themes.ts) plus structure: shapes, strokes, shadows, fonts, type treatment and density. The user picks
 * a design and a scheme (Dark, Light or System); there is no separate palette choice.
 *
 * theme/index.ts writes the palette for the resolved scheme, then every `vars` entry as a CSS custom property on <html> (camelCase → --kebab-case), sets
 * `data-design="<id>"` on <html>, loads the design's fonts, and multiplies the user's Text size and Density by
 * `textScale` and `density`. Screen CSS reads only these variables (see the "Design tokens" block in theme.css
 * for what each one is used on). For what tokens can't express, a design may ship `designs/<id>.css` whose rules
 * are all scoped under `:root[data-design="<id>"]`.
 *
 * Every value may be a plain string or `{ dark, light }` when it should differ in the light scheme (shadows mostly).
 * Values may reference palette variables, e.g. `'var(--raised)'` or `'color-mix(in srgb, var(--text) 8%, transparent)'`.
 */
import type { FontId } from '../fonts';
import type { ThemeTokens } from '../themes';

export type Themed = string | { dark: string; light: string };

export interface DesignVars {
  // Shape
  /** Multiplier for small literal radii written as calc(Npx * var(--radius-k)) (bars, chips, swatches). 0 = sharp. */
  radiusK: Themed;
  /** Small chips, kbd keys, thumbnails, tags. Walnut 4px. */
  radiusSmall: Themed;
  /** Buttons, inputs, selects, segmented controls. Walnut 6px. */
  radiusControl: Themed;
  /** List and tree rows, menu items. Walnut 6px. */
  radiusRow: Themed;
  /** Menus, popovers, tooltips, dialogs. Walnut 8px. */
  radiusMenu: Themed;
  /** Cards, boxed sections, code blocks, chat bubbles, the composer. Walnut 10px. */
  radiusCard: Themed;
  /** Panes and full screens. Walnut 12px. */
  radiusPane: Themed;
  /** Pill-shaped controls that are round by nature: toggle tracks and knobs, sliders, scrollbar thumb. Walnut 999px. */
  radiusRound: Themed;

  // Strokes
  /** Width of outlines around boxes: cards, inputs, buttons, menus, bubbles. 0 = strokeless. Walnut 1px. */
  strokeBox: Themed;
  /** Width of hairline dividers between rows, sections, panel edges. Walnut 1px. */
  strokeDivider: Themed;
  /** Width of a pane or screen outline. Walnut 1px. */
  strokePane: Themed;
  /** Width of focus and selection rings. Walnut 1px. */
  strokeFocus: Themed;
  /** solid | dashed | dotted, used for boxes and dividers. Walnut solid. */
  strokeStyle: Themed;

  // Fills
  /** Background of outlined boxes that are transparent in Walnut (inputs, cards, code blocks). Lets strokeless
   *  designs separate boxes by fill. Walnut transparent. */
  fillBox: Themed;
  /** Background of hovered rows and text/icon buttons. Walnut var(--hover). */
  fillHover: Themed;
  /** Background of the selected/active row, tab or segment. Walnut var(--hover). */
  fillSelected: Themed;

  // Elevation
  /** Menus, popovers, dialogs, dragged items. */
  shadowPop: Themed;
  /** A resting pane or screen lifting off the canvas. */
  shadowPane: Themed;
  /** Cards, boxed sections, the composer. Walnut none. */
  shadowCard: Themed;
  /** Buttons and inputs. Walnut none. */
  shadowControl: Themed;

  // Type
  weightDisplay: Themed;
  weightTitle: Themed;
  weightHeading: Themed;
  weightLabel: Themed;
  /** letter-spacing of .type-display and big titles. Walnut -0.03em. */
  trackingDisplay: Themed;
  /** letter-spacing of .type-title and screen titles. Walnut -0.015em. */
  trackingTitle: Themed;
  /** text-transform of section heads and group labels ("Accounts", "Recent"). Walnut none. */
  sectionCase: Themed;
  /** letter-spacing of section heads and group labels. Walnut normal. */
  sectionTracking: Themed;

  // Frame
  /** Height of the window title bar. Walnut 32px. */
  titlebarHeight: Themed;
  /** Width of the left nav rail. Walnut 56px. */
  railWidth: Themed;
  /** Width of the side panel (chats, files trees). Walnut 280px. */
  panelWidth: Themed;
  /** Gap around full screens (Settings, Providers...) inside the window. Walnut 8px. */
  screenInset: Themed;
}

export interface DesignFonts {
  /** Interface text: labels, rows, chat text. */
  ui: FontId;
  /** Titles and headings (.type-display/.type-title/.type-heading and screen titles). */
  display: FontId;
  /** Code blocks, diffs, commands, the editor and terminal. */
  code: FontId;
}

export interface Design {
  name: string;
  /** One short line for the picker ("Sharp corners, heavy strokes, grotesk type"). No dot separators. */
  description: string;
  fonts: DesignFonts;
  /** Multiplies the user's Text size. Use it when the design's UI font runs larger or smaller than Space Mono. */
  textScale: number;
  /** Multiplies the user's Density (row heights and padding). <1 is tighter. */
  density: number;
  /** The design's colours, one palette per scheme. Both must meet the contrast rules in ../themes.ts. */
  palette: DesignPalette;
  vars: DesignVars;
}

export interface DesignPalette {
  dark: ThemeTokens;
  light: ThemeTokens;
}
