/**
 * Theme runtime. The look is one choice, the design (./designs), shown in one of two schemes:
 *
 *   Design (`design` key, ./designs)   the whole look: its own dark and light palette (--bg, --text, --accent...)
 *                                      plus structure (radii, strokes, fills, shadows, fonts, type, frame sizes)
 *   Scheme (`scheme` key)              'dark' | 'light' | 'system'; System follows prefers-color-scheme live
 *
 * Both are written as CSS variables on <html>; components only ever read `var(--token)`. <html> also carries
 * `data-design="<design>"` and `data-scheme="dark|light"` (the resolved scheme).
 * Switching uses the View Transitions API (one crossfade of the whole window) and falls back to an instant swap.
 */
import { createSignal } from 'solid-js';
import { readPersisted, writePersisted } from '../persist';
import { prefersReducedMotion } from '../motion/reducedMotion';
import { sharedTokens, type Scheme, type ThemeTokens } from './themes';
import { defaultDesign, designs, type Design, type DesignId, type Themed } from './designs';
import { FONTS, type FontChoice } from './fonts';
import './theme.css';

export * from './themes';
export * from './designs';
export { FONTS, type FontId } from './fonts';

/** What the user picked: a fixed scheme or System (follow the OS). */
export type SchemeSetting = Scheme | 'system';

export const defaultScheme: SchemeSetting = 'dark';

/** Light palettes of the retired palette picker, used once to seed `scheme` from an old `theme` key. */
const oldLightPalettes = new Set(['walnutLight', 'paper', 'linen', 'mist', 'sage']);

const systemQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: light)')
  : undefined;

const [currentDesign, setCurrentDesign] = createSignal<DesignId>(validDesign(readPersisted('design', defaultDesign)));
const [schemeSetting, setSchemeSetting] = createSignal<SchemeSetting>(initialSchemeSetting());
const [systemScheme, setSystemScheme] = createSignal<Scheme>(systemQuery?.matches ? 'light' : 'dark');
export { currentDesign, schemeSetting };

/** A design and scheme whose variables are written on <html>. */
export interface AppliedLook {
  design: DesignId;
  scheme: Scheme;
}

const [appliedLook, setAppliedLook] = createSignal<AppliedLook>({ design: currentDesign(), scheme: currentScheme() });

/**
 * The look whose CSS variables are on <html> right now. It lags `currentDesign` while a new design's fonts load,
 * so code that reads computed variables (the Monaco theme) should key on this, not on the pickers' signals.
 */
export { appliedLook };

/** The scheme in effect: the user's choice, or the OS scheme when they picked System. */
export function currentScheme(): Scheme {
  return resolveScheme(schemeSetting());
}

/** The current scheme is light (light backgrounds, dark text). */
export function isLightTheme(): boolean {
  return currentScheme() === 'light';
}

function resolveScheme(setting: SchemeSetting): Scheme {
  return setting === 'system' ? systemScheme() : setting;
}

function validDesign(value: unknown): DesignId {
  return typeof value === 'string' && value in designs ? (value as DesignId) : defaultDesign;
}

function validScheme(value: unknown): SchemeSetting {
  return value === 'dark' || value === 'light' || value === 'system' ? value : defaultScheme;
}

function initialSchemeSetting(): SchemeSetting {
  const stored = readPersisted<unknown>('scheme', undefined);
  if (stored !== undefined) return validScheme(stored);
  // One-time migration: someone on a light palette before designs owned their colours keeps a light look.
  const oldTheme = readPersisted<unknown>('theme', undefined);
  return typeof oldTheme === 'string' && oldLightPalettes.has(oldTheme) ? 'light' : defaultScheme;
}

function kebab(name: string): string {
  return name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
}

function resolve(value: Themed, light: boolean): string {
  return typeof value === 'string' ? value : light ? value.light : value.dark;
}

/** Writes the design's palette for the scheme (every ThemeTokens entry plus the shared tokens). */
function writePalette(id: DesignId, scheme: Scheme): void {
  const root = document.documentElement;
  const tokens: ThemeTokens = designs[id].palette[scheme];
  for (const [name, value] of Object.entries(tokens)) root.style.setProperty('--' + kebab(name), value);
  for (const [name, value] of Object.entries(sharedTokens)) root.style.setProperty('--' + kebab(name), value);
  root.dataset.scheme = scheme;
  root.style.colorScheme = scheme;
}

function fontSlots(design: Design): Array<[string, FontChoice]> {
  return [
    ['--font-ui', FONTS[design.fonts.ui]],
    ['--font-display', FONTS[design.fonts.display]],
    ['--font-code', FONTS[design.fonts.code]],
  ];
}

/** Loads the design's font stylesheets and waits for the faces themselves, so a switch never shows a font swap. */
async function loadFonts(design: Design): Promise<void> {
  const slots = fontSlots(design);
  await Promise.all(slots.map(([cssVar, choice]) => choice.load().catch(error => {
    console.warn(`Could not load font for ${cssVar}`, error);
  })));
  const faces = slots.flatMap(([, choice]) => ['400', '700'].map(weight => `${weight} 13px ${choice.family}`));
  await Promise.all(faces.map(face => document.fonts.load(face).catch(() => undefined)));
}

function writeFonts(design: Design): void {
  const root = document.documentElement;
  for (const [cssVar, choice] of fontSlots(design)) root.style.setProperty(cssVar, choice.family);
}

/** Writes the design's structural variables. Some values differ in the light scheme, so re-run on a scheme change. */
function writeDesign(id: DesignId, scheme: Scheme): void {
  const root = document.documentElement;
  const design = designs[id];
  const light = scheme === 'light';
  for (const [name, value] of Object.entries(design.vars)) {
    root.style.setProperty('--' + kebab(name), resolve(value as Themed, light));
  }
  root.style.setProperty('--design-text-scale', String(design.textScale));
  root.style.setProperty('--design-density', String(design.density));
  root.dataset.design = id;
}

/** Palette first, then the design's variables resolved against the same scheme. */
function writeLook(id: DesignId, scheme: Scheme): void {
  writePalette(id, scheme);
  writeDesign(id, scheme);
  setAppliedLook({ design: id, scheme });
}

/** Applies the persisted design and scheme. Call once before mounting. */
export function installTheme(): void {
  const design = designs[currentDesign()];
  writeLook(currentDesign(), currentScheme());
  // Walnut's fonts are bundled, so the default design paints right away; others swap in once loaded.
  writeFonts(designs[defaultDesign]);
  void loadFonts(design).then(() => {
    if (designs[currentDesign()] === design) writeFonts(design);
  });
  systemQuery?.addEventListener('change', event => {
    const before = currentScheme();
    setSystemScheme(event.matches ? 'light' : 'dark');
    if (currentScheme() !== before) crossfade(() => writeLook(appliedLook().design, currentScheme()));
  });
}

interface ViewTransitionDocument {
  startViewTransition?: (update: () => void) => unknown;
}

function crossfade(apply: () => void): void {
  const transitions = document as unknown as ViewTransitionDocument;
  if (prefersReducedMotion() || typeof transitions.startViewTransition !== 'function') {
    apply();
    return;
  }
  transitions.startViewTransition(apply);
}

/** Sets Dark, Light or System with one window-wide crossfade (instant when reduced motion is on). */
export function setScheme(setting: SchemeSetting): void {
  const next = validScheme(setting);
  if (next === schemeSetting()) return;
  const before = currentScheme();
  setSchemeSetting(next);
  writePersisted('scheme', next);
  if (currentScheme() === before) return;
  crossfade(() => writeLook(appliedLook().design, currentScheme()));
}

/**
 * DEV preview harnesses: applies `?design=<id>` and `?scheme=dark|light|system` when present (persisted, like
 * picking them in Settings). Call after installTheme().
 */
export function applyLookFromQuery(params: URLSearchParams): void {
  const design = params.get('design');
  const scheme = params.get('scheme');
  if (design) setDesign(validDesign(design));
  if (scheme) setScheme(validScheme(scheme));
}

let designRequest = 0;

/**
 * Switches the design, colours and structure together, with one window-wide crossfade (instant when reduced motion
 * is on). The selection signal updates at once so pickers respond immediately; the crossfade starts once the
 * design's fonts are loaded.
 */
export function setDesign(id: DesignId): void {
  const next = validDesign(id);
  if (next === currentDesign()) return;
  setCurrentDesign(next);
  writePersisted('design', next);
  const request = ++designRequest;
  void loadFonts(designs[next]).then(() => {
    // A newer pick may have started while these fonts loaded.
    if (request !== designRequest) return;
    crossfade(() => {
      // Fonts first: appliedLook changes in writeLook, and its readers may measure the code font.
      writeFonts(designs[next]);
      writeLook(next, currentScheme());
    });
  });
}
