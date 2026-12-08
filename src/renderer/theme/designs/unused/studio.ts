/**
 * Studio: the classic desktop IDE look for people who live in a mainstream editor all day. IBM Plex Sans for the
 * interface and titles, JetBrains Mono for code. Panes are tiled almost edge to edge with near-square corners and
 * crisp 1px dividers; controls are flat with 2-3px corners, titles sit at normal IDE weights with no tight
 * tracking, and section heads are small caps-style uppercase labels like a tool window header.
 */
import type { Design } from '../types';

export const studio: Omit<Design, 'palette'> = {
  name: 'Studio',
  description: 'Classic IDE: tight corners, tiled panes, Plex Sans',
  fonts: {
    ui: 'ibm-plex-sans',
    display: 'ibm-plex-sans',
    code: 'jetbrains-mono',
  },
  textScale: 1.04,
  density: 0.94,
  vars: {
    radiusK: '0.4',
    radiusSmall: '2px',
    radiusControl: '3px',
    radiusRow: '2px',
    radiusMenu: '3px',
    radiusCard: '4px',
    radiusPane: '2px',
    radiusRound: '999px',

    strokeBox: '1px',
    strokeDivider: '1px',
    strokePane: '1px',
    strokeFocus: '1px',
    strokeStyle: 'solid',

    fillBox: 'color-mix(in srgb, var(--bg) 55%, transparent)',
    fillHover: 'var(--hover)',
    fillSelected: 'color-mix(in srgb, var(--accent) 14%, var(--hover))',

    shadowPop: {
      dark: '0 6px 18px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(0, 0, 0, 0.3)',
      light: '0 6px 18px rgba(0, 0, 0, 0.14), 0 1px 3px rgba(0, 0, 0, 0.1)',
    },
    shadowPane: 'none',
    shadowCard: 'none',
    shadowControl: 'none',

    weightDisplay: '700',
    weightTitle: '600',
    weightHeading: '600',
    weightLabel: '500',
    trackingDisplay: '-0.01em',
    trackingTitle: '0',
    sectionCase: 'uppercase',
    sectionTracking: '0.06em',

    titlebarHeight: '30px',
    railWidth: '48px',
    panelWidth: '264px',
    screenInset: '2px',
  },
};
