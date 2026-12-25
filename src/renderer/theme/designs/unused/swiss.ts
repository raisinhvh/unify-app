/**
 * Swiss: an International Typographic Style take on the editor for people who like a bold, graphic tool. Space
 * Grotesk at bold display weights with tight tracking, every corner square, and heavy 1.5-2px strokes mixed
 * toward the text colour so boxes read as confident black (or white) rules. Section heads are uppercase and widely
 * tracked like poster captions. No soft shadows anywhere: popovers lift with a single hard offset shadow.
 */
import type { Design } from '../types';

export const swiss: Design = {
  name: 'Swiss',
  description: 'Sharp corners, heavy strokes, grotesk type',
  fonts: {
    ui: 'space-grotesk',
    display: 'space-grotesk',
    code: 'jetbrains-mono',
  },
  textScale: 1.06,
  density: 1,
  // Stark and neutral: cool near-black or crisp white with no tint, and one Swiss red used only as the accent.
  palette: {
    dark: {
      bg: '#141516',
      surface: '#1A1B1D',
      raised: '#222326',
      hover: '#2B2D30',
      border: '#3A3C40',
      text: '#FFFFFF',
      text2: '#BDBFC3',
      text3: '#8A8D92',
      accent: '#E3261C',
      accentLight: '#E3261C',
      canvas: '#09090A',
      paneBorder: '#55585D',
      onAccent: '#FFFFFF',
      loaderDim: '#3A3C40',
      'chart-1': '#3987E5',
      'chart-2': '#D95926',
      'chart-3': '#199E70',
      'chart-4': '#C98500',
      'chart-5': '#D55181',
      'chart-6': '#008300',
    },
    light: {
      bg: '#FFFFFF',
      surface: '#F3F3F4',
      raised: '#FFFFFF',
      hover: '#E9E9EB',
      border: '#D4D4D8',
      text: '#0B0B0C',
      text2: '#47474C',
      text3: '#727278',
      accent: '#D7000F',
      accentLight: '#D7000F',
      canvas: '#E2E2E5',
      paneBorder: '#AFAFB5',
      onAccent: '#FFFFFF',
      loaderDim: '#D4D4D8',
      'chart-1': '#2A78D6',
      'chart-2': '#E8602C',
      'chart-3': '#1AA572',
      'chart-4': '#D99400',
      'chart-5': '#DF6898',
      'chart-6': '#008300',
    },
  },
  vars: {
    radiusK: '0',
    radiusSmall: '0',
    radiusControl: '0',
    radiusRow: '0',
    radiusMenu: '0',
    radiusCard: '0',
    radiusPane: '0',
    radiusRound: '0',

    strokeBox: '1.5px',
    strokeDivider: '1.5px',
    strokePane: '2px',
    strokeFocus: '2px',
    strokeStyle: 'solid',

    fillBox: 'transparent',
    fillHover: 'color-mix(in srgb, var(--text) 7%, transparent)',
    fillSelected: 'color-mix(in srgb, var(--text) 13%, transparent)',

    shadowPop: {
      dark: '5px 5px 0 rgba(0, 0, 0, 0.75)',
      light: '5px 5px 0 rgba(0, 0, 0, 0.82)',
    },
    shadowPane: 'none',
    shadowCard: 'none',
    shadowControl: 'none',

    weightDisplay: '700',
    weightTitle: '700',
    weightHeading: '700',
    weightLabel: '500',
    trackingDisplay: '-0.045em',
    trackingTitle: '-0.025em',
    sectionCase: 'uppercase',
    sectionTracking: '0.12em',

    titlebarHeight: '34px',
    railWidth: '56px',
    panelWidth: '280px',
    screenInset: '6px',
  },
};
