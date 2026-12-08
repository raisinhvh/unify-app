/**
 * Bundled fonts (no network). Designs (./designs) name fonts by id from FONTS; theme/index.ts loads the active
 * design's fonts and writes their stacks to --font-ui, --font-display and --font-code.
 *
 * Loaders are dynamic imports, so fonts the active design doesn't use stay out of the initial bundle. Walnut's
 * fonts (Space Mono, JetBrains Mono) are imported eagerly below so the first paint matches the default design.
 *
 * Adding a font: `npm install @fontsource-variable/<name>` (or @fontsource/<name> for static builds) in BOTH
 * unify-app/ and src/renderer/, list it in src/renderer/DEPENDENCIES.md, then add an entry here.
 */
import '@fontsource/space-mono/400.css';
import '@fontsource/space-mono/400-italic.css';
import '@fontsource/space-mono/700.css';
import '@fontsource/space-mono/700-italic.css';
import '@fontsource/jetbrains-mono/400.css';

export interface FontChoice {
  /** CSS font-family stack. Ends in a generic family. */
  family: string;
  /** Loads this font's @font-face CSS. Resolves once the stylesheet is injected. */
  load: () => Promise<unknown>;
}

const MONO = 'ui-monospace, monospace';
const SANS = 'ui-sans-serif, system-ui, sans-serif';
const SERIF = 'ui-serif, Georgia, serif';

export const FONTS = {
  // Mono
  'space-mono': {
    family: `'Space Mono', ${MONO}`,
    load: () => Promise.resolve(),
  },
  'jetbrains-mono': {
    family: `'JetBrains Mono', ${MONO}`,
    load: () => Promise.resolve(),
  },
  'ibm-plex-mono': {
    family: `'IBM Plex Mono', ${MONO}`,
    load: () => Promise.all([
      import('@fontsource/ibm-plex-mono/latin-400.css'),
      import('@fontsource/ibm-plex-mono/latin-500.css'),
      import('@fontsource/ibm-plex-mono/latin-600.css'),
      import('@fontsource/ibm-plex-mono/latin-700.css'),
    ]),
  },
  'geist-mono': {
    family: `'Geist Mono Variable', ${MONO}`,
    load: () => import('@fontsource-variable/geist-mono/wght.css'),
  },
  'fira-code': {
    family: `'Fira Code Variable', ${MONO}`,
    load: () => import('@fontsource-variable/fira-code/wght.css'),
  },
  'source-code-pro': {
    family: `'Source Code Pro Variable', ${MONO}`,
    load: () => import('@fontsource-variable/source-code-pro/wght.css'),
  },
  'roboto-mono': {
    family: `'Roboto Mono Variable', ${MONO}`,
    load: () => import('@fontsource-variable/roboto-mono/wght.css'),
  },
  'cascadia-code': {
    family: `'Cascadia Code', Consolas, ${MONO}`,
    load: () => Promise.all([
      import('@fontsource/cascadia-code/latin-400.css'),
      import('@fontsource/cascadia-code/latin-500.css'),
      import('@fontsource/cascadia-code/latin-600.css'),
      import('@fontsource/cascadia-code/latin-700.css'),
    ]),
  },
  // Sans
  'inter': {
    family: `'Inter Variable', ${SANS}`,
    load: () => import('@fontsource-variable/inter/wght.css'),
  },
  'geist': {
    family: `'Geist Variable', ${SANS}`,
    load: () => import('@fontsource-variable/geist/wght.css'),
  },
  'roboto': {
    family: `'Roboto Variable', ${SANS}`,
    load: () => import('@fontsource-variable/roboto/wght.css'),
  },
  'ibm-plex-sans': {
    family: `'IBM Plex Sans', ${SANS}`,
    load: () => Promise.all([
      import('@fontsource/ibm-plex-sans/latin-400.css'),
      import('@fontsource/ibm-plex-sans/latin-500.css'),
      import('@fontsource/ibm-plex-sans/latin-600.css'),
      import('@fontsource/ibm-plex-sans/latin-700.css'),
    ]),
  },
  'space-grotesk': {
    family: `'Space Grotesk Variable', ${SANS}`,
    load: () => import('@fontsource-variable/space-grotesk/wght.css'),
  },
  'nunito': {
    family: `'Nunito Variable', ${SANS}`,
    load: () => import('@fontsource-variable/nunito/wght.css'),
  },
  /** The OS interface font (Segoe UI, SF Pro, Cantarell...). Nothing to load. */
  'system': {
    family: `system-ui, -apple-system, 'Segoe UI', ${SANS}`,
    load: () => Promise.resolve(),
  },
  // Serif
  'source-serif': {
    family: `'Source Serif 4 Variable', ${SERIF}`,
    load: () => import('@fontsource-variable/source-serif-4/wght.css'),
  },
} satisfies Record<string, FontChoice>;

export type FontId = keyof typeof FONTS;
