/**
 * Compact: for people who keep many panes open on a laptop screen and want to see as much as possible at once.
 * Geist and Geist Mono at a slightly smaller size, tight rows, small 3-4px corners, thin dividers, and a slimmer
 * title bar, rail and side panel with a narrow gap around screens. Nothing drops below about 11px, so it stays
 * readable; it just wastes less space.
 */
import type { Design } from '../types';

export const compact: Omit<Design, 'palette'> = {
  name: 'Compact',
  description: 'Dense rows, small type, fits the most',
  fonts: {
    ui: 'geist',
    display: 'geist',
    code: 'geist-mono',
  },
  textScale: 0.92,
  density: 0.78,
  vars: {
    radiusK: '0.6',
    radiusSmall: '3px',
    radiusControl: '4px',
    radiusRow: '3px',
    radiusMenu: '5px',
    radiusCard: '5px',
    radiusPane: '6px',
    radiusRound: '999px',

    strokeBox: '1px',
    strokeDivider: '1px',
    strokePane: '1px',
    strokeFocus: '1px',
    strokeStyle: 'solid',

    fillBox: 'transparent',
    fillHover: 'var(--hover)',
    fillSelected: 'color-mix(in srgb, var(--text) 9%, var(--hover))',

    shadowPop: {
      dark: '0 8px 20px rgba(0, 0, 0, 0.4), 0 1px 3px rgba(0, 0, 0, 0.25)',
      light: '0 8px 20px rgba(0, 0, 0, 0.12), 0 1px 3px rgba(0, 0, 0, 0.08)',
    },
    shadowPane: {
      dark: 'none',
      light: '0 1px 2px rgba(0, 0, 0, 0.05)',
    },
    shadowCard: 'none',
    shadowControl: 'none',

    weightDisplay: '700',
    weightTitle: '650',
    weightHeading: '600',
    weightLabel: '500',
    trackingDisplay: '-0.02em',
    trackingTitle: '-0.01em',
    sectionCase: 'none',
    sectionTracking: 'normal',

    titlebarHeight: '26px',
    railWidth: '44px',
    panelWidth: '248px',
    screenInset: '4px',
  },
};
