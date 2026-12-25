/**
 * Pebble: round and friendly without stopping being a dev tool. Nunito everywhere in the interface, pill-shaped
 * buttons and inputs, big soft card corners and gently filled boxes with quiet strokes. Selection picks up a hint
 * of the palette accent. Code stays in Fira Code. For people who want the app to feel warm and approachable.
 */
import type { Design } from '../types';

export const pebble: Design = {
  name: 'Pebble',
  description: 'Round and friendly, Nunito',
  fonts: {
    ui: 'nunito',
    display: 'nunito',
    code: 'fira-code',
  },
  textScale: 1.08,
  density: 1.06,
  // Warm and cosy: a plum-tinted dark with a soft rose accent, and a creamy pastel light with a deeper rose.
  palette: {
    dark: {
      bg: '#221824',
      surface: '#291D2C',
      raised: '#322436',
      hover: '#3C2C41',
      border: '#4A3850',
      text: '#F8EAF0',
      text2: '#D2B7C5',
      text3: '#8E7386',
      accent: '#F4A6BC',
      accentLight: '#F4A6BC',
      canvas: '#160F18',
      paneBorder: '#5E4866',
      onAccent: '#2A1420',
      loaderDim: '#4A3446',
      'chart-1': '#3987E5',
      'chart-2': '#D95926',
      'chart-3': '#199E70',
      'chart-4': '#C98500',
      'chart-5': '#D55181',
      'chart-6': '#008300',
    },
    light: {
      bg: '#FCF4EC',
      surface: '#F6EADF',
      raised: '#FFFBF6',
      hover: '#F0DFD2',
      border: '#E6D0C2',
      text: '#3B2230',
      text2: '#6F4D5E',
      text3: '#987180',
      accent: '#B8456E',
      accentLight: '#B8456E',
      canvas: '#EFDDCF',
      paneBorder: '#D9BCAA',
      onAccent: '#FFF8F2',
      loaderDim: '#EAD2C4',
      'chart-1': '#2A78D6',
      'chart-2': '#E8602C',
      'chart-3': '#1AA572',
      'chart-4': '#D99400',
      'chart-5': '#DF6898',
      'chart-6': '#008300',
    },
  },
  vars: {
    radiusK: '2',
    radiusSmall: '8px',
    radiusControl: '999px',
    radiusRow: '12px',
    radiusMenu: '16px',
    radiusCard: '18px',
    radiusPane: '20px',
    radiusRound: '999px',

    strokeBox: '1px',
    strokeDivider: '1px',
    strokePane: '1px',
    strokeFocus: '2px',
    strokeStyle: 'solid',

    fillBox: 'color-mix(in srgb, var(--raised) 55%, transparent)',
    fillHover: 'var(--hover)',
    fillSelected: 'color-mix(in srgb, var(--accent) 12%, var(--hover))',

    shadowPop: {
      dark: '0 14px 36px rgba(0, 0, 0, 0.4), 0 3px 8px rgba(0, 0, 0, 0.24)',
      light: '0 14px 36px rgba(0, 0, 0, 0.12), 0 3px 8px rgba(0, 0, 0, 0.06)',
    },
    shadowPane: {
      dark: 'none',
      light: '0 2px 4px rgba(0, 0, 0, 0.04), 0 4px 16px rgba(0, 0, 0, 0.05)',
    },
    shadowCard: {
      dark: 'none',
      light: '0 1px 3px rgba(0, 0, 0, 0.04)',
    },
    shadowControl: 'none',

    weightDisplay: '800',
    weightTitle: '800',
    weightHeading: '700',
    weightLabel: '600',
    trackingDisplay: '-0.015em',
    trackingTitle: '-0.005em',
    sectionCase: 'none',
    sectionTracking: 'normal',

    titlebarHeight: '34px',
    railWidth: '60px',
    panelWidth: '284px',
    screenInset: '10px',
  },
};
