/**
 * Builds the Unify Companion PWA and commits it into a local clone of the GitHub Pages repo.
 *
 *   node scripts/companion-deploy.mjs <path-to-unify-companion-clone>
 *
 * Replaces every tracked file in the clone (keeping .git) with dist/companion, adds .nojekyll and commits.
 * It never pushes; run `git push` in the clone yourself.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const appRoot = fileURLToPath(new URL('..', import.meta.url));
const configFile = join(appRoot, 'src', 'companion', 'vite.config.ts');
const distDirectory = join(appRoot, 'dist', 'companion');

function fail(message) {
  console.error(`companion-deploy: ${message}`);
  process.exit(1);
}

function git(cloneDirectory, args, options = {}) {
  return execFileSync('git', args, {
    cwd: cloneDirectory,
    encoding: 'utf8',
    stdio: options.quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
}

const cloneArgument = process.argv[2];
if (!cloneArgument) {
  fail('usage: node scripts/companion-deploy.mjs <path-to-unify-companion-clone>');
}
const cloneDirectory = resolve(cloneArgument);
if (!existsSync(join(cloneDirectory, '.git'))) {
  fail(`${cloneDirectory} is not a git clone (no .git folder).`);
}
if (resolve(cloneDirectory) === resolve(appRoot) || resolve(appRoot).startsWith(resolve(cloneDirectory))) {
  fail('the clone path must be a separate repository, not the Unify repo.');
}

console.log('Building companion…');
await build({ configFile, mode: 'production', logLevel: 'warn' });
if (!existsSync(join(distDirectory, 'index.html')) || !existsSync(join(distDirectory, 'sw.js'))) {
  fail(`build did not produce index.html and sw.js in ${distDirectory}.`);
}

console.log(`Replacing contents of ${cloneDirectory}…`);
// Remove tracked files through git, then anything left over (untracked build leftovers), keeping .git.
git(cloneDirectory, ['rm', '-rq', '--ignore-unmatch', '.'], { quiet: true });
for (const entry of readdirSync(cloneDirectory)) {
  if (entry === '.git') {
    continue;
  }
  rmSync(join(cloneDirectory, entry), { recursive: true, force: true });
}

cpSync(distDirectory, cloneDirectory, { recursive: true });
// GitHub Pages: serve files as-is (no Jekyll processing of underscored paths).
writeFileSync(join(cloneDirectory, '.nojekyll'), '');

git(cloneDirectory, ['add', '-A']);
const status = git(cloneDirectory, ['status', '--porcelain'], { quiet: true });
if (!status.trim()) {
  console.log('No changes to commit.');
  process.exit(0);
}

const packageJson = JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8'));
const fileCount = readdirSync(distDirectory, { recursive: true }).filter(name =>
  statSync(join(distDirectory, String(name))).isFile(),
).length;
git(cloneDirectory, ['commit', '-q', '-m', `Deploy Unify Companion ${packageJson.version}`]);
console.log(`Committed ${fileCount} files. Push from ${cloneDirectory} to publish.`);
