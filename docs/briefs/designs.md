# Designs: filling in a design

Unify's look has two axes, chosen independently in Settings > Appearance:
- **Palette**: colours (`src/renderer/theme/themes.ts`, 13 themes, dark and light). Don't touch.
- **Design**: structure: radii, strokes, fills, shadows, fonts, type weights/tracking/case, density, text scale,
  frame sizes. One file per design in `src/renderer/theme/designs/<id>.ts`, plus an optional `<id>.css`.

Every screen's CSS reads design tokens, so a design is mostly its `vars`. Read first:
- `src/renderer/theme/designs/types.ts`: what every field and var means (`Themed` = a string or `{ dark, light }`).
- `src/renderer/theme/designs/walnut.ts`: the default and the user's favourite. **Never change it.**
- The "Design tokens" comment block at the top of `src/renderer/theme/theme.css`.
- `src/renderer/theme/fonts.ts`: the `FONTS` registry. Use only those font ids (space-mono, jetbrains-mono,
  ibm-plex-mono, geist-mono, fira-code, source-code-pro, cascadia-code, inter, geist, ibm-plex-sans,
  space-grotesk, nunito, system, source-serif). Need another one? Say so in your report, don't add it.

## What a design must be

- A **plausible code editor / dev tool look**. Distinct at a glance from Walnut and from the other designs, but
  not "out there": no novelty, no gimmicks, nothing a developer wouldn't use daily.
- Good in **both dark and light palettes** (use `Themed` values for shadows/fills that need it).
- **All text fits.** If your fonts are wider/narrower than Space Mono, tune `textScale` so labels, buttons,
  rail, tabs and settings rows don't clip or wrap badly. Check long labels in the screenshots.
- Colours come from palette vars (`var(--border)`, `var(--hover)`, `var(--raised)`, `color-mix(...)` of them);
  never a literal hex except black/white shadow rgba.
- Prefer vars. Use `<id>.css` (rules scoped under `:root[data-design="<id>"]`) only for what vars can't express,
  and keep it short. Note the Appearance picker previews only apply vars and fonts, not the CSS file, so the vars
  alone should carry the character.
- Keep the file's header comment: one paragraph describing the feel and who it's for.

## You own

Only your own design files (`<id>.ts`, `<id>.css`). Don't edit `index.ts`, `types.ts`, `walnut.ts`,
`theme.css`, screen CSS or other designs. If a screen ignores a token (still rounded / wrong font under your
design), list the file and selector in your report instead of fixing it.

## Verify

Renderer root: `unify-app/src/renderer`. A vite dev server runs on 127.0.0.1:5173 (never stop it; shot.mjs
reuses it, and parallel runs are safe).

- `node tools/shot.mjs <fixtures> --design <id> --out <your chat folder>/<id>` with and without
  `--theme walnutLight`. Fixtures are `tools/fixtures/*.json`; cover at least: home, chatpane, shell2x2,
  chat-slash, providers-usage, toolpack-packages, agents, hub-update-detail, usage-popover. Also open Settings >
  Appearance once: `--eval "import('/router.ts').then(r => r.navigate('settings')).then(() => import('/screens/settings/SettingsScreen.tsx')).then(s => s.openSettingsSection('appearance'))"`.
- Look at every image yourself. Iterate until it looks deliberate and polished: spacing rhythm, consistent
  corners, readable hierarchy, no clipped text.
- Compare with Walnut shots of the same fixtures (`--design walnut`) to make sure it's clearly different.
- `npx tsc --noEmit -p tsconfig.json` (a pre-existing error in `engine/runtime/dependencies.ts` isn't yours).

## Report

Per design: one line on the look, fonts, notable vars, scoped CSS (if any) and why, screens that ignored tokens,
and paths to one dark + one light screenshot of `chatpane` and `shell2x2`.
