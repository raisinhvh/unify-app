/**
 * Flat: a no-depth look for people who want the quietest, most uniform surface. No shadows anywhere and no box
 * outlines; cards, inputs and selected rows are separated purely by solid fill steps (raised, hover, a firmer
 * selected tone). Only faint hairline dividers remain. Medium corners, Geist throughout, small-caps-style section
 * labels in tracked uppercase.
 */
import type { Design } from '../types';

export const flat: Omit<Design, 'palette'> = {
  name: 'Flat',
  description: 'No strokes or shadows, separated by fill',
  fonts: {
    ui: 'geist',
    display: 'geist',
    code: 'geist-mono',
  },
  textScale: 1.03,
  density: 1,
  vars: {
    radiusK: '0.7',
    radiusSmall: '3px',
    radiusControl: '5px',
    radiusRow: '5px',
    radiusMenu: '6px',
    radiusCard: '6px',
    radiusPane: '8px',
    radiusRound: '999px',

    strokeBox: '0px',
    strokeDivider: '1px',
    strokePane: '0px',
    strokeFocus: '2px',
    strokeStyle: 'solid',

    fillBox: 'var(--raised)',
    fillHover: 'var(--hover)',
    fillSelected: 'color-mix(in srgb, var(--hover) 55%, var(--border))',

    shadowPop: 'none',
    shadowPane: 'none',
    shadowCard: 'none',
    shadowControl: 'none',

    weightDisplay: '700',
    weightTitle: '600',
    weightHeading: '600',
    weightLabel: '500',
    trackingDisplay: '-0.02em',
    trackingTitle: '-0.01em',
    sectionCase: 'uppercase',
    sectionTracking: '0.07em',

    titlebarHeight: '32px',
    railWidth: '56px',
    panelWidth: '272px',
    screenInset: '6px',
  },
};
