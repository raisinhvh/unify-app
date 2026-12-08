/**
 * Soft: a calm, strokeless look for people who find outlines noisy. Boxes have no borders; they sit on a faint
 * raised fill and lift off the page with layered, diffuse shadows (fuller on light palettes, restrained on dark).
 * Generous rounding, Inter for the interface and Geist Mono for code. Hairline dividers stay so lists still read.
 */
import type { Design } from '../types';

export const soft: Omit<Design, 'palette'> = {
  name: 'Soft',
  description: 'No strokes, rounded cards, gentle shadows',
  fonts: {
    ui: 'inter',
    display: 'inter',
    code: 'geist-mono',
  },
  textScale: 1.03,
  density: 1.04,
  vars: {
    radiusK: '1.4',
    radiusSmall: '6px',
    radiusControl: '9px',
    radiusRow: '8px',
    radiusMenu: '12px',
    radiusCard: '14px',
    radiusPane: '14px',
    radiusRound: '999px',

    strokeBox: '0px',
    strokeDivider: '1px',
    strokePane: {
      dark: '1px',
      light: '0px',
    },
    strokeFocus: '2px',
    strokeStyle: 'solid',

    fillBox: 'var(--raised)',
    fillHover: 'var(--hover)',
    fillSelected: 'color-mix(in srgb, var(--text) 6%, var(--hover))',

    shadowPop: {
      dark: '0 16px 40px rgba(0, 0, 0, 0.42), 0 4px 12px rgba(0, 0, 0, 0.26)',
      light: '0 18px 44px rgba(0, 0, 0, 0.12), 0 4px 12px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.04)',
    },
    shadowPane: {
      dark: '0 4px 18px rgba(0, 0, 0, 0.32)',
      light: '0 2px 6px rgba(0, 0, 0, 0.04), 0 8px 28px rgba(0, 0, 0, 0.07)',
    },
    shadowCard: {
      dark: '0 1px 2px rgba(0, 0, 0, 0.22), 0 4px 14px rgba(0, 0, 0, 0.16)',
      light: '0 1px 2px rgba(0, 0, 0, 0.04), 0 4px 14px rgba(0, 0, 0, 0.06), 0 12px 32px rgba(0, 0, 0, 0.04)',
    },
    shadowControl: {
      dark: '0 1px 2px rgba(0, 0, 0, 0.24)',
      light: '0 1px 2px rgba(0, 0, 0, 0.06), 0 2px 6px rgba(0, 0, 0, 0.04)',
    },

    weightDisplay: '700',
    weightTitle: '650',
    weightHeading: '600',
    weightLabel: '500',
    trackingDisplay: '-0.025em',
    trackingTitle: '-0.012em',
    sectionCase: 'none',
    sectionTracking: 'normal',

    titlebarHeight: '34px',
    railWidth: '58px',
    panelWidth: '280px',
    screenInset: '10px',
  },
};
