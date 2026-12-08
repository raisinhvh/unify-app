/**
 * Walnut: the original Unify look and the default. Hairline strokes, softly rounded boxes, Space Mono.
 * These values are the reference: every tokenised CSS rule must render exactly as it did before tokens existed.
 * Do not change them.
 */
import type { Design } from './types';

export const walnut: Design = {
  name: 'Walnut',
  description: 'Hairline strokes, soft corners, Space Mono',
  fonts: {
    ui: 'space-mono',
    display: 'space-mono',
    code: 'jetbrains-mono',
  },
  textScale: 1,
  density: 1,
  palette: {
    dark: {
      bg: '#0D0B09',
      surface: '#13100E',
      raised: '#1B1714',
      hover: '#241F1B',
      border: '#2E2722',
      text: '#EFEAE4',
      text2: '#A89E94',
      text3: '#6C625A',
      accent: '#EFE6DA',
      accentLight: '#EFE6DA',
      canvas: '#070605',
      paneBorder: '#3E352E',
      onAccent: '#0D0B09',
      loaderDim: '#4A3A28',
    },
    light: {
      bg: '#F5EFE6',
      surface: '#EEE6DA',
      raised: '#FBF8F3',
      hover: '#E5DBCC',
      border: '#D8CBB8',
      text: '#2A1E15',
      text2: '#65523F',
      text3: '#8C7762',
      accent: '#3A2A1E',
      accentLight: '#3A2A1E',
      canvas: '#E6DCCD',
      paneBorder: '#CDBEA8',
      onAccent: '#F5EFE6',
      loaderDim: '#D9C7A6',
    },
  },
  vars: {
    radiusK: '1',
    radiusSmall: '4px',
    radiusControl: '6px',
    radiusRow: '6px',
    radiusMenu: '8px',
    radiusCard: '10px',
    radiusPane: '12px',
    radiusRound: '999px',

    strokeBox: '1px',
    strokeDivider: '1px',
    strokePane: '1px',
    strokeFocus: '1px',
    strokeStyle: 'solid',

    fillBox: 'transparent',
    fillHover: 'var(--hover)',
    fillSelected: 'var(--hover)',

    shadowPop: '0 12px 32px rgba(0, 0, 0, 0.36), 0 2px 6px rgba(0, 0, 0, 0.24)',
    shadowPane: {
      dark: 'none',
      light: '0 1px 2px rgba(0, 0, 0, 0.05), 0 2px 10px rgba(0, 0, 0, 0.05)',
    },
    shadowCard: 'none',
    shadowControl: 'none',

    weightDisplay: '900',
    weightTitle: '800',
    weightHeading: '700',
    weightLabel: '500',
    trackingDisplay: '-0.03em',
    trackingTitle: '-0.015em',
    sectionCase: 'none',
    sectionTracking: 'normal',

    titlebarHeight: '32px',
    railWidth: '56px',
    panelWidth: '280px',
    screenInset: '8px',
  },
};
