# Design tokens: tokenising the renderer CSS

Unify's look now has two axes: a **palette** (colours, `theme/themes.ts`, unchanged) and a **design** (structure: radii,
strokes, fills, shadows, fonts, type treatment; `theme/designs/`). Designs only work if screen CSS reads design tokens
instead of literal values. Your job is to make your folders read them.

Read first: the "Design tokens" comment block at the top of `src/renderer/theme/theme.css` (the token list and what
each is for) and `src/renderer/theme/designs/types.ts` (what each token means). `theme/designs/walnut.ts` holds
Walnut's values, which equal today's literals.

Renderer root (run every command from here): `C:/Users/User/Documents/Projects/AI Stuff/Programs/Unify/unify-app/src/renderer`.

## The one hard rule

**Walnut must render pixel-identically.** Replace a literal only with a token whose Walnut value is exactly that
literal (see the table). Never change colours, spacing, sizes, layout or transitions. If a box needs a token that
doesn't exist, leave it and list it in your report; don't add variables to `theme.css` (main agent owns it).

## Mapping (Walnut value in brackets)

| Today | Becomes |
|---|---|
| `border: 1px solid var(--border)` on a box (card, input, button, menu, bubble, chip, kbd, section box) | `border: var(--line-box)` |
| `border-top/-bottom/-left/-right: 1px solid var(--border)` (hairline divider, row separator, panel edge, header rule) | `border-top: var(--line-divider)` etc. |
| `border: 1px solid var(--pane-border)` (pane, full screen) | `border: var(--line-pane)` |
| 1px border in another colour (`var(--text3)`, `var(--del)`, `color-mix(...)`) | `border: var(--stroke-box) var(--stroke-style) <same colour>` (box) or `var(--stroke-divider) ...` (divider) |
| focus / selection outlines `outline: 1px solid X` | `outline: var(--stroke-focus) solid X` |
| `1px dashed` borders | `var(--stroke-box) dashed <colour>` (keep dashed: it's semantic, e.g. a drop zone) |
| border widths other than 1px (1.5px, 2px rings, 3px scrollbar padding) | leave as is |
| `border-radius: 4px` | `var(--radius-small)` [4px] |
| `border-radius: 6px` on controls / rows | `var(--radius-control)` / `var(--radius-row)` [6px] |
| `border-radius: 8px` on menus, popovers, tooltips, dialogs | `var(--radius-menu)` [8px] |
| `border-radius: 10px` on cards, boxed sections, code blocks, bubbles, composer | `var(--radius-card)` [10px] |
| `border-radius: 12px` on panes / screens | `var(--radius-pane)` [12px] |
| `999px` on toggles, sliders, progress tracks, pill-shaped bars | `var(--radius-round)` [999px] |
| any other literal radius `Npx` (1px, 2px, 3px, 7px, 9px, 5px...) or one of the above where the semantic doesn't fit | `calc(Npx * var(--radius-k))` [k = 1] |
| `calc(var(--radius-control) - 2px)` style nested radii | `max(0px, calc(var(--radius-control) - 2px))` |
| `50%` on dots, avatars, spinners, status lights | leave |
| `border-radius: inherit` | leave |
| `font-family` of titles/headings that use `--weight-title`/`--weight-display`/`--weight-heading` or `.type-title`-like sizes (screen titles, pane titles, page heads, hero text) | add `font-family: var(--font-display)` |
| a literal family name anywhere | `var(--font-ui)` / `var(--font-mono)` |
| `letter-spacing: -0.03em` on display text, `-0.015em` on titles | `var(--tracking-display)` / `var(--tracking-title)` |
| section heads / group labels ("Accounts", "Recent", "Today") that have **no** text-transform or letter-spacing today | add `text-transform: var(--section-case); letter-spacing: var(--section-tracking);` (Walnut: none / normal). Ones already uppercase stay as they are. |
| outlined box with no `background` (transparent) | add `background: var(--fill-box)` [transparent] |
| `background: var(--hover)` on a hover state of a row / text button / icon button | `var(--fill-hover)` [var(--hover)] |
| `background: var(--hover)` marking the selected/active row, tab, segment | `var(--fill-selected)` [var(--hover)] |
| card-like boxes and the composer with no box-shadow | add `box-shadow: var(--shadow-card)` [none] |
| buttons / inputs with no box-shadow | add `box-shadow: var(--shadow-control)` [none] (skip where a transition or focus ring already uses box-shadow) |
| popovers / menus / dialogs | `box-shadow: var(--shadow-pop)` (most already do) |
| hard-coded rail width 56px, panel width 280px, titlebar height 32px, screen inset 8px | `var(--rail-width)`, `var(--panel-width)`, `var(--titlebar-height)`, `var(--screen-inset)` |

Inline styles in your `.tsx` files (`style={{ borderRadius: ... }}`, SVG `rx`) follow the same rules where they draw
UI chrome (not icons or illustrations).

Judgment calls: decide box vs divider by what the element is, not by the CSS shape. When unsure, pick the token
whose purpose (in `types.ts`) matches what a designer would expect to change together.

## Verify

A shared vite dev server is already running on 127.0.0.1:5173; `tools/shot.mjs` reuses it. Never stop it.
Always pass `--out <your own folder>` (under the chat folder given in your task) so parallel agents don't clash.

1. **Before you edit anything**, capture baselines of the fixtures that show your screens, in Walnut Dark and Walnut
   Light: `node tools/shot.mjs <fixtures...> --wait 2500 --out <dir>/before` and again with `--theme walnutLight`.
   Fixtures are `tools/fixtures/*.json` (`extends: base`, `persisted.route` picks the screen). If none shows a
   screen you own, add new fixture files `tools/fixtures/<screen>-<state>.json` (new files only; don't edit existing ones).
2. Edit.
3. Re-capture into `<dir>/after` and diff:
   `python "C:/Users/User/Documents/Projects/AI Stuff/Programs/Unify/.unify/tools/image-diff.py" <dir>/before <dir>/after --out <dir>/diff`
   Every pair must be `same`. Tiny diffs on animated things (loaders, relative times, carets) are noise; re-shoot to
   confirm. Other agents are editing other folders at the same time, so a diff outside your area may be theirs:
   mention it, don't chase it.
4. Capture the same fixtures with `--design probe` (a deliberately loud test design: radii 0, 3px dashed strokes,
   magenta box fill, cyan hover/selected, yellow hard card shadows, Inter + serif titles, bigger frame). Look at
   the images: anything in your area still rounded, still a thin solid line, or still in Space Mono reads a
   literal. Fix and repeat.
5. `npx tsc --noEmit -p tsconfig.json` (one pre-existing error in `engine/runtime/dependencies.ts` is not yours).

## Report

Short: files changed, anything you deliberately left literal and why, tokens you wished existed, and the
before/after diff result. Delete your screenshot folders' scratch images only if they're inside the repo (they
shouldn't be).
