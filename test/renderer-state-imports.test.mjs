/**
 * The state modules of Creatives must not import components, not even through another file. In the dev build an edit to
 * a component marks everything that imports it as changed; the next hot reload then loads a second, empty copy of the
 * state, and the timeline and the live picture go blank while the files are fine.
 */
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const app = process.env.UNIFY_TEST_APP_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..');
const folder = 'src/renderer/screens/creatives';

test('Creatives state modules do not depend on components', async () => {
  const entries = readdirSync(join(app, folder)).filter(name => name.endsWith('.ts') && !name.endsWith('.d.ts'));
  assert.ok(entries.includes('state.ts'));
  const { metafile } = await build({
    absWorkingDir: app,
    entryPoints: entries.map(name => `${folder}/${name}`),
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    outdir: 'unused',
    packages: 'external',
    // Vite's own import endings, which esbuild does not know.
    plugins: [{ name: 'vite-queries', setup: ({ onResolve }) => onResolve({ filter: /\?(worker|url|raw|inline)/ }, () => ({ external: true })) }],
    jsx: 'preserve',
    logLevel: 'silent',
    alias: { '@engine': join(app, 'src/engine') },
    loader: { '.css': 'empty', '.woff2': 'empty', '.woff': 'empty', '.svg': 'empty', '.png': 'empty' },
  });
  const wrong = Object.entries(metafile.inputs).flatMap(([file, input]) => (
    file.endsWith('.tsx') ? [] : input.imports.filter(item => item.path.endsWith('.tsx')).map(item => `${file} imports ${item.path}`)
  ));
  assert.deepEqual(wrong, []);
});
