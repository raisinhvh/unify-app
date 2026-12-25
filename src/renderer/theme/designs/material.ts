/**
 * Material: Google's Material 3 as it ships in Android and Google's web apps. Roboto throughout, regular-weight
 * headlines, tonal surfaces instead of outlines (panes separate by fill, not stroke), rounded containers, fully
 * rounded buttons, a wide navigation rail, and the M3 baseline purple as the primary colour. Code in Roboto Mono.
 */
import type { Design } from './types';

export const material: Design = {
  name: 'Material',
  description: 'Google Material 3, tonal surfaces, Roboto',
  fonts: {
    ui: 'roboto',
    display: 'roboto',
    code: 'roboto-mono',
  },
  textScale: 1.06,
  density: 1.04,
  // The M3 baseline scheme: surface / surface-container tones, outline-variant strokes, primary #6750A4 / #D0BCFF.
  palette: {
    dark: {
      bg: '#1D1B20',
      surface: '#211F26',
      raised: '#2B2930',
      hover: '#36343B',
      border: '#49454F',
      text: '#E6E0E9',
      text2: '#CAC4D0',
      text3: '#938F99',
      accent: '#D0BCFF',
      accentLight: '#D0BCFF',
      canvas: '#121015',
      paneBorder: '#36343B',
      onAccent: '#381E72',
      loaderDim: '#36343B',
      'chart-1': '#8F7BE0',
      'chart-2': '#D9652F',
      'chart-3': '#2AA38A',
      'chart-4': '#BF8410',
      'chart-5': '#D4588A',
      'chart-6': '#4E9438',
    },
    light: {
      bg: '#FEF7FF',
      surface: '#F7F2FA',
      raised: '#FFFFFF',
      hover: '#ECE6F0',
      border: '#CAC4D0',
      text: '#1D1B20',
      text2: '#49454F',
      text3: '#79747E',
      accent: '#6750A4',
      accentLight: '#6750A4',
      canvas: '#E6E0E9',
      paneBorder: '#D8D2DC',
      onAccent: '#FFFFFF',
      loaderDim: '#E6E0E9',
      'chart-1': '#6750A4',
      'chart-2': '#D9622B',
      'chart-3': '#16997F',
      'chart-4': '#C98700',
      'chart-5': '#D6608F',
      'chart-6': '#2E7D32',
    },
  },
  vars: {
    radiusK: '2',
    radiusSmall: '8px',
    radiusControl: '20px',
    radiusRow: '999px',
    radiusMenu: '12px',
    radiusCard: '12px',
    radiusPane: '16px',
    radiusRound: '999px',

    strokeBox: '1px',
    strokeDivider: '1px',
    strokePane: '0',
    strokeFocus: '2px',
    strokeStyle: 'solid',

    fillBox: 'var(--surface)',
    fillHover: 'color-mix(in srgb, var(--text) 8%, transparent)',
    fillSelected: 'color-mix(in srgb, var(--accent) 18%, transparent)',

    shadowPop: {
      dark: '0 1px 2px rgba(0, 0, 0, 0.3), 0 2px 6px 2px rgba(0, 0, 0, 0.15)',
      light: '0 1px 2px rgba(0, 0, 0, 0.3), 0 2px 6px 2px rgba(0, 0, 0, 0.15)',
    },
    shadowPane: 'none',
    shadowCard: 'none',
    shadowControl: 'none',

    weightDisplay: '400',
    weightTitle: '400',
    weightHeading: '500',
    weightLabel: '500',
    trackingDisplay: '-0.01em',
    trackingTitle: '0',
    sectionCase: 'none',
    sectionTracking: '0.01em',

    titlebarHeight: '36px',
    railWidth: '72px',
    panelWidth: '280px',
    screenInset: '8px',
  },
};
