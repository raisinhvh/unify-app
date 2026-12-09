/**
 * Unify Companion (phone PWA). Builds the desktop renderer's store and chat components into a mobile shell.
 *
 *   npx vite --config src/companion/vite.config.ts          dev server on :5175 (add ?mock for fixture data)
 *   npx vite build --config src/companion/vite.config.ts    dist/companion, served from /unify-companion/
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

const companionRoot = fileURLToPath(new URL('.', import.meta.url));
const engineRoot = fileURLToPath(new URL('../engine', import.meta.url));
const packageJson = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig({
  root: companionRoot,
  base: '/unify-companion/',
  publicDir: 'public',
  plugins: [solid()],
  define: {
    __COMPANION_VERSION__: JSON.stringify(packageJson.version),
  },
  resolve: {
    alias: {
      // Type-only imports of the engine protocol, as in the renderer.
      '@engine': engineRoot,
    },
    // The renderer has its own node_modules copy of solid-js; two copies would mean two reactive runtimes.
    dedupe: ['solid-js'],
  },
  server: {
    port: 5175,
    strictPort: true,
    host: true,
  },
  build: {
    outDir: '../../dist/companion',
    emptyOutDir: true,
    target: ['safari16', 'chrome120'],
    sourcemap: false,
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL('./index.html', import.meta.url)),
        sw: fileURLToPath(new URL('./sw.ts', import.meta.url)),
      },
      output: {
        // The service worker must sit at the app root with a stable name so its scope covers the whole app.
        entryFileNames: chunk => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
});
