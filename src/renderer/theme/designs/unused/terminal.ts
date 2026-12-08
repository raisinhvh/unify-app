/**
 * Terminal: a polished TUI for people who live in a shell. JetBrains Mono for everything, including titles, set
 * at even weights with no tight tracking. Corners are square, boxes keep solid 1px outlines while every divider
 * between rows and sections is a dashed rule, section heads are uppercase like status-line labels, and nothing
 * casts a shadow. The frame is a little more compact: a shorter title bar, a slimmer rail and panes tiled close.
 */
import type { Design } from '../types';

export const terminal: Omit<Design, 'palette'> = {
  name: 'Terminal',
  description: 'Mono everywhere, square corners, dashed rules',
  fonts: {
    ui: 'jetbrains-mono',
    display: 'jetbrains-mono',
    code: 'jetbrains-mono',
  },
  textScale: 1,
  density: 0.92,
  vars: {
    radiusK: '0',
    radiusSmall: '0',
    radiusControl: '0',
    radiusRow: '0',
    radiusMenu: '0',
    radiusCard: '0',
    radiusPane: '0',
    radiusRound: '2px',

    strokeBox: '1px',
    strokeDivider: '1px',
    strokePane: '1px',
    strokeFocus: '1px',
    strokeStyle: 'dashed',

    fillBox: 'transparent',
    fillHover: 'var(--hover)',
    fillSelected: 'color-mix(in srgb, var(--accent) 15%, transparent)',

    shadowPop: 'none',
    shadowPane: 'none',
    shadowCard: 'none',
    shadowControl: 'none',

    weightDisplay: '800',
    weightTitle: '700',
    weightHeading: '700',
    weightLabel: '500',
    trackingDisplay: '-0.01em',
    trackingTitle: '0',
    sectionCase: 'uppercase',
    sectionTracking: '0.08em',

    titlebarHeight: '28px',
    railWidth: '48px',
    panelWidth: '272px',
    screenInset: '3px',
  },
};
