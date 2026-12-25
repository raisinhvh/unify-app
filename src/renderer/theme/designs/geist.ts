/**
 * Geist: Vercel's design system as it ships on vercel.com. Geist Sans and Geist Mono, pure black or white with a
 * strict gray scale and no hue, monochrome primary buttons, 1px borders paired with soft layered shadows, tightly
 * tracked semibold headings and slightly compact rows.
 */
import type { Design } from './types';

export const geist: Design = {
  name: 'Geist',
  description: 'Vercel Geist, monochrome, Geist type',
  fonts: {
    ui: 'geist',
    display: 'geist',
    code: 'geist-mono',
  },
  textScale: 1.05,
  density: 0.98,
  // Geist background-100/200 and gray-100..1000 in both schemes; the primary is the foreground itself.
  palette: {
    dark: {
      bg: '#0A0A0A',
      surface: '#111111',
      raised: '#1A1A1A',
      hover: '#1F1F1F',
      border: '#2E2E2E',
      text: '#EDEDED',
      text2: '#A1A1A1',
      text3: '#737373',
      accent: '#EDEDED',
      accentLight: '#EDEDED',
      canvas: '#000000',
      paneBorder: '#3D3D3D',
      onAccent: '#0A0A0A',
      loaderDim: '#2E2E2E',
      'chart-1': '#3987E5',
      'chart-2': '#D95926',
      'chart-3': '#199E70',
      'chart-4': '#C98500',
      'chart-5': '#D55181',
      'chart-6': '#008300',
    },
    light: {
      bg: '#FFFFFF',
      surface: '#FAFAFA',
      raised: '#FFFFFF',
      hover: '#F2F2F2',
      border: '#EBEBEB',
      text: '#171717',
      text2: '#666666',
      text3: '#8F8F8F',
      accent: '#171717',
      accentLight: '#171717',
      canvas: '#EDEDED',
      paneBorder: '#E0E0E0',
      onAccent: '#FFFFFF',
      loaderDim: '#EBEBEB',
      'chart-1': '#2A78D6',
      'chart-2': '#E8602C',
      'chart-3': '#1AA572',
      'chart-4': '#D99400',
      'chart-5': '#DF6898',
      'chart-6': '#008300',
    },
  },
  vars: {
    radiusK: '1',
    radiusSmall: '4px',
    radiusControl: '6px',
    radiusRow: '6px',
    radiusMenu: '12px',
    radiusCard: '8px',
    radiusPane: '12px',
    radiusRound: '999px',

    strokeBox: '1px',
    strokeDivider: '1px',
    strokePane: '1px',
    strokeFocus: '2px',
    strokeStyle: 'solid',

    fillBox: 'transparent',
    fillHover: 'var(--hover)',
    fillSelected: 'color-mix(in srgb, var(--text) 8%, transparent)',

    shadowPop: {
      dark: '0 0 0 1px rgba(255, 255, 255, 0.145), 0 16px 32px rgba(0, 0, 0, 0.5)',
      light: '0 0 0 1px rgba(0, 0, 0, 0.08), 0 4px 8px -4px rgba(0, 0, 0, 0.04), 0 16px 24px -8px rgba(0, 0, 0, 0.06)',
    },
    shadowPane: {
      dark: 'none',
      light: '0 2px 2px rgba(0, 0, 0, 0.04)',
    },
    shadowCard: {
      dark: 'none',
      light: '0 2px 2px rgba(0, 0, 0, 0.04)',
    },
    shadowControl: 'none',

    weightDisplay: '600',
    weightTitle: '600',
    weightHeading: '600',
    weightLabel: '500',
    trackingDisplay: '-0.04em',
    trackingTitle: '-0.02em',
    sectionCase: 'none',
    sectionTracking: 'normal',

    titlebarHeight: '32px',
    railWidth: '56px',
    panelWidth: '280px',
    screenInset: '8px',
  },
};
