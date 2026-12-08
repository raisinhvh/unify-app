/**
 * Wireframe: a calm blueprint look for people who want to see the structure of every screen. Geist Mono for the
 * interface and titles, IBM Plex Mono for code. Every box, control and pane is a thin outline on a transparent
 * fill; hover and selection are only faint tints, and popovers are set apart by a canvas-coloured gap ring rather
 * than a drop shadow. Small 2-4px corners keep it precise without feeling harsh.
 */
import type { Design } from '../types';

export const wireframe: Omit<Design, 'palette'> = {
  name: 'Wireframe',
  description: 'Outlines on everything, no fills',
  fonts: {
    ui: 'geist-mono',
    display: 'geist-mono',
    code: 'ibm-plex-mono',
  },
  textScale: 1,
  density: 1,
  vars: {
    radiusK: '0.5',
    radiusSmall: '2px',
    radiusControl: '3px',
    radiusRow: '3px',
    radiusMenu: '4px',
    radiusCard: '4px',
    radiusPane: '4px',
    radiusRound: '999px',

    strokeBox: '1px',
    strokeDivider: '1px',
    strokePane: '1px',
    strokeFocus: '1px',
    strokeStyle: 'solid',

    fillBox: 'transparent',
    fillHover: 'color-mix(in srgb, var(--text) 4%, transparent)',
    fillSelected: 'color-mix(in srgb, var(--accent) 9%, transparent)',

    shadowPop: '0 0 0 4px var(--bg), 0 0 0 5px var(--border)',
    shadowPane: 'none',
    shadowCard: 'none',
    shadowControl: 'none',

    weightDisplay: '600',
    weightTitle: '600',
    weightHeading: '500',
    weightLabel: '400',
    trackingDisplay: '-0.02em',
    trackingTitle: '-0.01em',
    sectionCase: 'uppercase',
    sectionTracking: '0.08em',

    titlebarHeight: '32px',
    railWidth: '52px',
    panelWidth: '280px',
    screenInset: '8px',
  },
};
