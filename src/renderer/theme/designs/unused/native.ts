/**
 * Native: feels like a well-made desktop app that belongs to your OS. The system UI font everywhere (Segoe UI,
 * SF Pro...), Cascadia Code for code, moderate corners (7px controls, 12px panes), and buttons and inputs that sit
 * slightly raised off the surface with a faint fill and a soft one-pixel shadow. Menus float on a soft, wide
 * shadow. For people who want Unify to look like the rest of their desktop rather than a themed tool.
 */
import type { Design } from '../types';

export const native: Omit<Design, 'palette'> = {
  name: 'Native',
  description: 'Your system font, quiet raised controls',
  fonts: {
    ui: 'system',
    display: 'system',
    code: 'cascadia-code',
  },
  textScale: 1.04,
  density: 1,
  vars: {
    radiusK: '1.2',
    radiusSmall: '5px',
    radiusControl: '7px',
    radiusRow: '6px',
    radiusMenu: '10px',
    radiusCard: '10px',
    radiusPane: '12px',
    radiusRound: '999px',

    strokeBox: '1px',
    strokeDivider: '1px',
    strokePane: '1px',
    strokeFocus: '2px',
    strokeStyle: 'solid',

    fillBox: {
      dark: 'color-mix(in srgb, var(--text) 4%, transparent)',
      light: 'color-mix(in srgb, var(--raised) 70%, transparent)',
    },
    fillHover: 'color-mix(in srgb, var(--text) 7%, transparent)',
    fillSelected: 'color-mix(in srgb, var(--text) 11%, transparent)',

    shadowPop: {
      dark: '0 16px 40px rgba(0, 0, 0, 0.5), 0 4px 12px rgba(0, 0, 0, 0.3)',
      light: '0 16px 40px rgba(0, 0, 0, 0.16), 0 4px 12px rgba(0, 0, 0, 0.08)',
    },
    shadowPane: {
      dark: '0 1px 3px rgba(0, 0, 0, 0.4)',
      light: '0 1px 3px rgba(0, 0, 0, 0.08), 0 4px 14px rgba(0, 0, 0, 0.06)',
    },
    shadowCard: {
      dark: '0 1px 2px rgba(0, 0, 0, 0.3)',
      light: '0 1px 2px rgba(0, 0, 0, 0.06)',
    },
    shadowControl: {
      dark: '0 1px 0 rgba(255, 255, 255, 0.04) inset, 0 1px 2px rgba(0, 0, 0, 0.45)',
      light: '0 1px 2px rgba(0, 0, 0, 0.1), 0 0 0 0.5px rgba(0, 0, 0, 0.04)',
    },

    weightDisplay: '700',
    weightTitle: '600',
    weightHeading: '600',
    weightLabel: '500',
    trackingDisplay: '-0.015em',
    trackingTitle: '-0.005em',
    sectionCase: 'none',
    sectionTracking: 'normal',

    titlebarHeight: '34px',
    railWidth: '56px',
    panelWidth: '280px',
    screenInset: '8px',
  },
};
