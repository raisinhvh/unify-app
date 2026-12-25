/**
 * macOS: Apple's native app look (Finder, Notes, Xcode). Inter standing in for SF Pro, bold large titles with
 * tight tracking, neutral graphite surfaces, gray sidebar selection, filled text fields, push buttons with a soft
 * drop shadow, menus that float on a thin dark ring and a wide accent focus ring. System blue accent.
 */
import type { Design } from './types';

export const macos: Design = {
  name: 'macOS',
  description: 'Apple macOS, graphite surfaces, SF-style type',
  fonts: {
    ui: 'inter',
    display: 'inter',
    code: 'source-code-pro',
  },
  textScale: 1.04,
  density: 1,
  // macOS window, sidebar and control backgrounds; label / secondaryLabel / tertiaryLabel; system blue.
  palette: {
    dark: {
      bg: '#1E1E1E',
      surface: '#252527',
      raised: '#2C2C2E',
      hover: '#3A3A3C',
      border: '#38383A',
      text: '#F5F5F7',
      text2: '#98989D',
      text3: '#6E6E73',
      accent: '#0A6CDB',
      accentLight: '#0A84FF',
      canvas: '#121212',
      paneBorder: '#48484A',
      onAccent: '#FFFFFF',
      loaderDim: '#3A3A3C',
      'chart-1': '#3D8EF0',
      'chart-2': '#E0662A',
      'chart-3': '#22A67A',
      'chart-4': '#C08400',
      'chart-5': '#D9588A',
      'chart-6': '#2F9130',
    },
    light: {
      bg: '#FFFFFF',
      surface: '#F5F5F7',
      raised: '#FFFFFF',
      hover: '#EDEDF0',
      border: '#D2D2D7',
      text: '#1D1D1F',
      text2: '#6E6E73',
      text3: '#8E8E93',
      accent: '#0071E3',
      accentLight: '#0071E3',
      canvas: '#E3E3E8',
      paneBorder: '#C7C7CC',
      onAccent: '#FFFFFF',
      loaderDim: '#D2D2D7',
      'chart-1': '#0071E3',
      'chart-2': '#E8632B',
      'chart-3': '#17996C',
      'chart-4': '#D99400',
      'chart-5': '#E0689A',
      'chart-6': '#1F7F22',
    },
  },
  vars: {
    radiusK: '1.2',
    radiusSmall: '5px',
    radiusControl: '6px',
    radiusRow: '6px',
    radiusMenu: '10px',
    radiusCard: '10px',
    radiusPane: '12px',
    radiusRound: '999px',

    strokeBox: '1px',
    strokeDivider: '1px',
    strokePane: '1px',
    strokeFocus: '3px',
    strokeStyle: 'solid',

    fillBox: 'var(--raised)',
    fillHover: 'color-mix(in srgb, var(--text) 6%, transparent)',
    fillSelected: 'color-mix(in srgb, var(--text) 11%, transparent)',

    shadowPop: {
      dark: '0 0 0 0.5px rgba(0, 0, 0, 0.6), 0 10px 30px rgba(0, 0, 0, 0.45)',
      light: '0 0 0 0.5px rgba(0, 0, 0, 0.12), 0 10px 30px rgba(0, 0, 0, 0.18)',
    },
    shadowPane: {
      dark: 'none',
      light: '0 1px 3px rgba(0, 0, 0, 0.08)',
    },
    shadowCard: 'none',
    shadowControl: {
      dark: 'inset 0 0.5px 0 rgba(255, 255, 255, 0.08)',
      light: '0 0.5px 1px rgba(0, 0, 0, 0.15)',
    },

    weightDisplay: '700',
    weightTitle: '700',
    weightHeading: '600',
    weightLabel: '500',
    trackingDisplay: '-0.022em',
    trackingTitle: '-0.012em',
    sectionCase: 'none',
    sectionTracking: 'normal',

    titlebarHeight: '38px',
    railWidth: '56px',
    panelWidth: '260px',
    screenInset: '8px',
  },
};
