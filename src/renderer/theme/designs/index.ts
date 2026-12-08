/**
 * Design registry. Owner: main agent. Each design lives in its own file (`<id>.ts`, optional `<id>.css`) and
 * carries its own dark and light palette. The CSS files are always loaded; their rules only match under
 * :root[data-design="<id>"].
 *
 * Walnut is Unify's own look and the default. The others each follow a real design system as it ships in real
 * apps (Google's Material 3, GitHub's Primer, macOS, Vercel's Geist): its surfaces, corners, strokes, type and accent.
 *
 * Retired designs sit in ./unused and are never imported, so they stay out of the build.
 * To revive one: move it back here (fix the `../types` import), give it a `palette` if it lacks one, and register it below.
 */
import type { Design } from './types';
import { walnut } from './walnut';
import { material } from './material';
import { primer } from './primer';
import { macos } from './macos';
import { geist } from './geist';
import './material.css';
import './primer.css';
import './macos.css';
import './geist.css';

export type { Design, DesignPalette, DesignVars, DesignFonts, Themed } from './types';

export type DesignId = 'walnut' | 'material' | 'primer' | 'macos' | 'geist';

export const designs: Record<DesignId, Design> = {
  walnut,
  material,
  primer,
  macos,
  geist,
};

/** Picker order. */
export const designOrder: DesignId[] = ['walnut', 'material', 'primer', 'macos', 'geist'];

export const defaultDesign: DesignId = 'walnut';
