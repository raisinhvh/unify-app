/**
 * Editorial: a quiet, magazine-like layout for people who read more than they click. Source Serif titles at
 * book weights over an Inter interface, with boxes reduced to hairline dividers: cards and panes lose their
 * outlines and fills, so sections are separated by rules and whitespace instead. Rows breathe a little more,
 * section heads are small tracked capitals, and only menus and popovers cast a soft shadow.
 */
import type { Design } from '../types';

export const editorial: Omit<Design, 'palette'> = {
  name: 'Editorial',
  description: 'Serif headings, open layout, dividers only',
  fonts: {
    ui: 'inter',
    display: 'source-serif',
    code: 'ibm-plex-mono',
  },
  textScale: 1.05,
  density: 1.1,
  vars: {
    radiusK: '0.6',
    radiusSmall: '3px',
    radiusControl: '4px',
    radiusRow: '4px',
    radiusMenu: '6px',
    radiusCard: '6px',
    radiusPane: '6px',
    radiusRound: '999px',

    strokeBox: '0',
    strokeDivider: '1px',
    strokePane: '0',
    strokeFocus: '1px',
    strokeStyle: 'solid',

    fillBox: 'transparent',
    fillHover: 'color-mix(in srgb, var(--text) 5%, transparent)',
    fillSelected: 'color-mix(in srgb, var(--text) 8%, transparent)',

    shadowPop: {
      dark: '0 10px 30px rgba(0, 0, 0, 0.4)',
      light: '0 10px 30px rgba(0, 0, 0, 0.1), 0 1px 3px rgba(0, 0, 0, 0.06)',
    },
    shadowPane: 'none',
    shadowCard: 'none',
    shadowControl: 'none',

    weightDisplay: '700',
    weightTitle: '600',
    weightHeading: '600',
    weightLabel: '500',
    trackingDisplay: '-0.015em',
    trackingTitle: '-0.005em',
    sectionCase: 'uppercase',
    sectionTracking: '0.12em',

    titlebarHeight: '36px',
    railWidth: '56px',
    panelWidth: '296px',
    screenInset: '12px',
  },
};
