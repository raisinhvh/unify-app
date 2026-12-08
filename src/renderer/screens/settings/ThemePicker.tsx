/**
 * Look picker (Figma 25b Themes 306:12078 and the 26e Extras cards). A design is the whole look, colours included
 * (theme/index.ts); the Dark / Light / System scheme is a separate select row (settings/catalog.ts).
 *
 *   <DesignCards />          Settings: a grid of live mini windows, one per design, with name and description
 *   <DesignCards compact />  Setup: the same cards, smaller, name only
 *
 * Cards call setDesign, which crossfades the whole window. Each preview applies its design's own palette (for the
 * current scheme), variables and fonts on its root, so every card shows its own look whatever is active.
 * Everything comes from the registry: no per-design styling here.
 */
import { For, onMount, Show, type JSX } from 'solid-js';
import { Icon } from '../../components';
import { createSpring, pressable } from '../../motion';
import {
  currentDesign,
  currentScheme,
  designOrder,
  designs,
  FONTS,
  setDesign,
  sharedTokens,
  type DesignId,
  type Themed,
} from '../../theme';

/** camelCase design var name → CSS custom property, the same conversion theme/index.ts uses. */
function cssVarName(name: string): string {
  return '--' + name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
}

function resolveThemed(value: Themed, light: boolean): string {
  if (typeof value === 'string') return value;
  return light ? value.light : value.dark;
}

/** The design's palette, variables and font stacks as inline custom properties, for the current scheme. */
function designPreviewStyle(id: DesignId): JSX.CSSProperties {
  const design = designs[id];
  const scheme = currentScheme();
  const light = scheme === 'light';
  const style: Record<string, string> = {};
  for (const [name, value] of Object.entries(design.palette[scheme])) {
    style[cssVarName(name)] = value;
  }
  for (const [name, value] of Object.entries(sharedTokens)) {
    style[cssVarName(name)] = value;
  }
  for (const [name, value] of Object.entries(design.vars)) {
    style[cssVarName(name)] = resolveThemed(value as Themed, light);
  }
  style['--font-ui'] = FONTS[design.fonts.ui].family;
  style['--font-display'] = FONTS[design.fonts.display].family;
  style['--font-code'] = FONTS[design.fonts.code].family;
  return style as JSX.CSSProperties;
}

/** Loads a design's three fonts so its preview draws in them (the loaders are cached imports). */
function loadDesignFonts(id: DesignId): void {
  const fonts = designs[id].fonts;
  for (const font of [fonts.ui, fonts.display, fonts.code]) {
    FONTS[font].load().catch(() => undefined);
  }
}

/**
 * A tiny window in the design's own variables: the rail on the canvas, then a pane holding a list with a selected
 * row and a page with a title in the display font, a bubble and a line of code, all in the design's own colours.
 * `ring` (0..1) fades the selection ring, which follows the design's own card radius.
 */
export function DesignPreview(props: { id: DesignId; ring?: number }): JSX.Element {
  return (
    <span class="design-preview" style={designPreviewStyle(props.id)} aria-hidden="true">
      <span class="design-preview-window">
        <span class="design-preview-rail">
          <span class="design-preview-rail-dot selected" />
          <span class="design-preview-rail-dot" />
          <span class="design-preview-rail-dot" />
        </span>
        <span class="design-preview-pane">
          <span class="design-preview-list">
            <span class="design-preview-row">
              <span class="design-preview-bar" style={{ width: '70%' }} />
            </span>
            <span class="design-preview-row selected">
              <span class="design-preview-bar strong" style={{ width: '82%' }} />
            </span>
            <span class="design-preview-row">
              <span class="design-preview-bar" style={{ width: '58%' }} />
            </span>
          </span>
          <span class="design-preview-page">
            <span class="design-preview-title">Aa Title</span>
            <span class="design-preview-bubble">
              <span class="design-preview-bar strong" style={{ width: '90%' }} />
              <span class="design-preview-bar" style={{ width: '62%' }} />
            </span>
            <span class="design-preview-code">fn run()</span>
          </span>
        </span>
      </span>
      <Show when={props.ring !== undefined}>
        <span class="design-preview-ring" style={{ opacity: Math.max(0, Math.min(1, props.ring ?? 0)) }} />
      </Show>
    </span>
  );
}

function DesignCard(props: { id: DesignId; compact: boolean }): JSX.Element {
  const design = () => designs[props.id];
  const selected = () => currentDesign() === props.id;
  const ring = createSpring(() => (selected() ? 1 : 0), 'indicator', { fadeOnly: true });
  const mark = createSpring(() => (selected() ? 1 : 0), 'pop');
  onMount(() => loadDesignFonts(props.id));
  return (
    <button
      type="button"
      class="design-card"
      classList={{ selected: selected() }}
      role="radio"
      aria-checked={selected()}
      aria-label={`${design().name}. ${design().description}`}
      title={props.compact ? design().description : undefined}
      ref={element => pressable(element, 0.97)}
      onClick={() => setDesign(props.id)}
    >
      <DesignPreview id={props.id} ring={ring()} />
      <span class="design-card-text">
        <span class="design-card-name-line">
          <span class="design-card-name">{design().name}</span>
          <Icon
            name="check"
            size={14}
            class="design-card-check"
            style={{ opacity: Math.max(0, Math.min(1, mark())), transform: `scale(${0.6 + 0.4 * mark()})` }}
          />
        </span>
        <Show when={!props.compact}>
          <span class="design-card-description type-caption">{design().description}</span>
        </Show>
      </span>
    </button>
  );
}

export function DesignCards(props: { compact?: boolean }): JSX.Element {
  return (
    <div class="design-cards" classList={{ compact: !!props.compact }} role="radiogroup" aria-label="Design">
      <For each={designOrder}>{id => <DesignCard id={id} compact={!!props.compact} />}</For>
    </div>
  );
}
