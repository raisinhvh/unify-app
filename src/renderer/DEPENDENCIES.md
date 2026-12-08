# Renderer dependencies

Merge these into the root `package.json` of Unify, then delete the temporary
`src/renderer/package.json`, `package-lock.json` and `node_modules/` (all gitignored).
Versions are the ones the renderer was built and tested with.

## dependencies

| Package | Version | Why |
| --- | --- | --- |
| `solid-js` | ^1.9.3 (tested 1.9.20) | UI framework (signals, `render`, `<For>`, `<Show>`...) |
| `markdown-it` | ^14.1.0 (tested 14.3.3) | Assistant message markdown (`screens/chats/markdown.ts`), same parser family as DSH |
| `@fontsource/*`, `@fontsource-variable/*` | ^5.3 | Design fonts, bundled locally and lazy-loaded per design (`theme/fonts.ts` `FONTS` registry): space-mono, jetbrains-mono, ibm-plex-mono, ibm-plex-sans, cascadia-code (static); geist-mono, fira-code, source-code-pro, roboto-mono, space-grotesk, inter, geist, roboto, nunito, source-serif-4 (variable). Installed in both `unify-app/` and `src/renderer/` |
| `monaco-editor` | ^0.52.2 | Files screen code editor (`screens/files/monaco.ts`, lazy-loaded). Workers use Vite `?worker` imports, no plugin or CDN, so the app CSP (`'self'`) is enough |

## devDependencies

| Package | Version | Why |
| --- | --- | --- |
| `vite` | ^6.0.3 (tested 6.4.6) | Dev server (port 5173) and build (`vite.config.ts`, outDir `dist/renderer`) |
| `vite-plugin-solid` | ^2.11.0 | Solid JSX transform |
| `typescript` | ^5.7.2 | Type checking (`tsc --noEmit -p src/renderer/tsconfig.json`) |
| `@types/markdown-it` | ^14.1.2 | Types for markdown-it |
| `@types/node` | ^22.10.0 | `vite.config.ts` and `tools/shot.mjs` |

## Scripts to add

```json
{
  "dev:renderer": "vite --config src/renderer/vite.config.ts",
  "build:renderer": "vite build --config src/renderer/vite.config.ts",
  "typecheck:renderer": "tsc --noEmit -p src/renderer/tsconfig.json",
  "shot": "node src/renderer/tools/shot.mjs"
}
```

## Notes

- `tools/shot.mjs` uses Node's built-in `WebSocket` (Node 22+) and an installed Microsoft Edge; it has no npm deps of its own.
- Fonts come from the active design (`theme/designs/`); there is no user font setting. Add a font by installing its Fontsource package and adding an entry to `FONTS`.
