/**
 * Primer: GitHub's design system as it ships on github.com. The system UI font (Segoe UI on Windows, SF on macOS)
 * at semibold headings, crisp 1px borders on everything, 6px controls and boxes, 12px overlays, compact rows and
 * GitHub's blue accent. Overlays lift with Primer's ringed shadow. Code in Cascadia Code (GitHub's Windows stack).
 */
import type { Design } from './types';

export const primer: Design = {
  name: 'Primer',
  description: 'GitHub Primer, crisp borders, system type',
  fonts: {
    ui: 'system',
    display: 'system',
    code: 'cascadia-code',
  },
  textScale: 1.06,
  density: 0.96,
  // GitHub's default dark and light themes: canvas.default / subtle / inset, border.default, fg.muted, accent.fg.
  palette: {
    dark: {
      bg: '#0D1117',
      surface: '#151B23',
      raised: '#1C2128',
      hover: '#212830',
      border: '#30363D',
      text: '#E6EDF3',
      text2: '#9198A1',
      text3: '#6E7681',
      accent: '#4493F8',
      accentLight: '#4493F8',
      canvas: '#010409',
      paneBorder: '#3D444D',
      onAccent: '#0D1117',
      loaderDim: '#30363D',
      'chart-1': '#4493F8',
      'chart-2': '#DB6D28',
      'chart-3': '#2AA58A',
      'chart-4': '#BC860C',
      'chart-5': '#D55A8E',
      'chart-6': '#3A9142',
    },
    light: {
      bg: '#FFFFFF',
      surface: '#F6F8FA',
      raised: '#FFFFFF',
      hover: '#EFF2F5',
      border: '#D1D9E0',
      text: '#1F2328',
      text2: '#59636E',
      text3: '#818B98',
      accent: '#0969DA',
      accentLight: '#0969DA',
      canvas: '#E6EAEF',
      paneBorder: '#C8D1DA',
      onAccent: '#FFFFFF',
      loaderDim: '#D1D9E0',
      'chart-1': '#0969DA',
      'chart-2': '#D9622B',
      'chart-3': '#1A9E83',
      'chart-4': '#C98700',
      'chart-5': '#D6609A',
      'chart-6': '#1A7F37',
    },
  },
  vars: {
    radiusK: '1',
    radiusSmall: '3px',
    radiusControl: '6px',
    radiusRow: '6px',
    radiusMenu: '12px',
    radiusCard: '6px',
    radiusPane: '12px',
    radiusRound: '999px',

    strokeBox: '1px',
    strokeDivider: '1px',
    strokePane: '1px',
    strokeFocus: '2px',
    strokeStyle: 'solid',

    fillBox: 'transparent',
    fillHover: 'var(--hover)',
    fillSelected: 'color-mix(in srgb, var(--text) 10%, transparent)',

    shadowPop: {
      dark: '0 0 0 1px #3D444D, 0 6px 12px -3px rgba(1, 4, 9, 0.4), 0 6px 18px rgba(1, 4, 9, 0.4)',
      light: '0 0 0 1px #D1D9E0, 0 1px 3px rgba(31, 35, 40, 0.12), 0 8px 24px rgba(66, 74, 83, 0.12)',
    },
    shadowPane: {
      dark: 'none',
      light: '0 1px 0 rgba(31, 35, 40, 0.04)',
    },
    shadowCard: 'none',
    shadowControl: {
      dark: 'none',
      light: '0 1px 0 rgba(31, 35, 40, 0.04)',
    },

    weightDisplay: '600',
    weightTitle: '600',
    weightHeading: '600',
    weightLabel: '500',
    trackingDisplay: '-0.01em',
    trackingTitle: '0',
    sectionCase: 'none',
    sectionTracking: 'normal',

    titlebarHeight: '32px',
    railWidth: '56px',
    panelWidth: '280px',
    screenInset: '8px',
  },
};
