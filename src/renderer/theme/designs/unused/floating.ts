/**
 * Floating: panes and screens hover over the window as separate cards. A wider window margin, large pane corners
 * and a real drop shadow under every pane (deep on dark palettes, airy on light ones) give the workspace depth;
 * menus and popovers sit visibly higher still. Inter for the interface with Space Grotesk titles. For people who
 * like a layered, spatial workspace.
 */
import type { Design } from '../types';

export const floating: Omit<Design, 'palette'> = {
  name: 'Floating',
  description: 'Panes float as cards over the window',
  fonts: {
    ui: 'inter',
    display: 'space-grotesk',
    code: 'jetbrains-mono',
  },
  textScale: 1.03,
  density: 1,
  vars: {
    radiusK: '1.25',
    radiusSmall: '5px',
    radiusControl: '8px',
    radiusRow: '7px',
    radiusMenu: '12px',
    radiusCard: '12px',
    radiusPane: '16px',
    radiusRound: '999px',

    strokeBox: '1px',
    strokeDivider: '1px',
    strokePane: {
      dark: '1px',
      light: '0px',
    },
    strokeFocus: '1px',
    strokeStyle: 'solid',

    fillBox: 'transparent',
    fillHover: 'var(--hover)',
    fillSelected: 'var(--hover)',

    shadowPop: {
      dark: '0 28px 70px rgba(0, 0, 0, 0.6), 0 8px 20px rgba(0, 0, 0, 0.38)',
      light: '0 24px 60px rgba(0, 0, 0, 0.18), 0 6px 16px rgba(0, 0, 0, 0.08)',
    },
    shadowPane: {
      dark: '0 14px 40px rgba(0, 0, 0, 0.55), 0 3px 10px rgba(0, 0, 0, 0.35)',
      light: '0 14px 40px rgba(0, 0, 0, 0.10), 0 3px 10px rgba(0, 0, 0, 0.06)',
    },
    shadowCard: 'none',
    shadowControl: 'none',

    weightDisplay: '700',
    weightTitle: '650',
    weightHeading: '600',
    weightLabel: '500',
    trackingDisplay: '-0.03em',
    trackingTitle: '-0.015em',
    sectionCase: 'none',
    sectionTracking: 'normal',

    titlebarHeight: '38px',
    railWidth: '58px',
    panelWidth: '280px',
    screenInset: '16px',
  },
};
