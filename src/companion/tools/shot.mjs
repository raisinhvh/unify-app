#!/usr/bin/env node
/**
 * Screenshots companion screens at phone size with headless Edge against the companion dev server in ?mock mode.
 *
 *   node src/companion/tools/shot.mjs --out <dir> "chats=?mock&tab=chats" "chat=?mock#chat=s-acp"
 *   node src/companion/tools/shot.mjs --out <dir> --size 390x844 --wait 2500 "name=<query+hash>"
 *   node src/companion/tools/shot.mjs --out <dir> "sheet=?mock&tab=chats" --eval "<js run before the capture>"
 *
 * Console errors and uncaught exceptions of the page are printed.
 * --scheme dark|light picks the app's colour scheme.
 * Each shot is name=<query+hash appended to the base URL>. Starts vite on 5175 (or reuses a running one) and stops what it started.
 * Each capture first waits for the app to render into #root (a cold vite start can take many seconds), then --wait.
 * localStorage is cleared between shots so pairing / tab state never leaks across them.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const toolsDirectory = dirname(fileURLToPath(import.meta.url));
const companionRoot = resolve(toolsDirectory, '..');
const port = 5175;
const baseUrl = `http://127.0.0.1:${port}/unify-companion/`;
const debugPort = 9333 + (process.pid % 2000);
const profileDirectory = join(tmpdir(), `unify-companion-shot-${process.pid}`);

function parseArgs(argv) {
  const options = { shots: [], size: '390x844', out: '', wait: 2500, eval: '', after: 700, scale: 2, scheme: '' };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--size') options.size = argv[++index];
    else if (arg === '--out') options.out = resolve(argv[++index]);
    else if (arg === '--wait') options.wait = Number(argv[++index]);
    else if (arg === '--eval') options.eval = argv[++index];
    else if (arg === '--after') options.after = Number(argv[++index]);
    else if (arg === '--scale') options.scale = Number(argv[++index]);
    else if (arg === '--scheme') options.scheme = argv[++index];
    else {
      const separator = arg.indexOf('=');
      options.shots.push({ name: arg.slice(0, separator), suffix: arg.slice(separator + 1) });
    }
  }
  if (!options.out) throw new Error('--out <dir> is required.');
  return options;
}

function findEdge() {
  const candidates = [
    process.env.EDGE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/microsoft-edge',
  ].filter(Boolean);
  const found = candidates.find(path => existsSync(path));
  if (!found) throw new Error('Microsoft Edge not found; set EDGE_PATH.');
  return found;
}

function delay(milliseconds) {
  return new Promise(resolvePromise => setTimeout(resolvePromise, milliseconds));
}

async function serverIsUp() {
  try {
    const response = await fetch(baseUrl);
    return response.ok;
  } catch {
    return false;
  }
}

async function startVite() {
  if (await serverIsUp()) return undefined;
  const { createServer } = await import('vite');
  const server = await createServer({
    configFile: join(companionRoot, 'vite.config.ts'),
    server: { port, strictPort: true, host: '127.0.0.1' },
    logLevel: 'warn',
  });
  await server.listen();
  return server;
}

async function launchEdge(edge) {
  const child = spawn(
    edge,
    [
      '--headless=new',
      '--hide-scrollbars',
      '--no-first-run',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profileDirectory}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      const targets = await response.json();
      const page = targets.find(target => target.type === 'page');
      if (page) return { child, pageSocketUrl: page.webSocketDebuggerUrl };
    } catch {
      // Not listening yet.
    }
    await delay(100);
  }
  child.kill();
  throw new Error('Edge remote debugging did not come up.');
}

/** Prints errors and uncaught exceptions of the page, so a broken screen is not mistaken for a slow one. */
function reportPageProblem(message) {
  if (message.method === 'Runtime.exceptionThrown') {
    const details = message.params.exceptionDetails;
    console.warn('page exception:', (details.exception?.description ?? details.text).slice(0, 600));
  }
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
    const text = message.params.args.map(arg => arg.value ?? arg.description ?? '').join(' ');
    console.warn('page error:', text.slice(0, 600));
  }
}

function connectCdp(socketUrl) {
  return new Promise((resolvePromise, reject) => {
    const socket = new WebSocket(socketUrl);
    const pending = new Map();
    let nextId = 1;
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      reportPageProblem(message);
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result);
    });
    socket.addEventListener('error', reject);
    socket.addEventListener('open', () => {
      resolvePromise({
        send(method, params = {}) {
          const id = nextId;
          nextId += 1;
          socket.send(JSON.stringify({ id, method, params }));
          return new Promise((resolveSend, rejectSend) => pending.set(id, { resolve: resolveSend, reject: rejectSend }));
        },
        close() {
          socket.close();
        },
      });
    });
  });
}

/**
 * Waits until the app has rendered into #root. A cold vite start (dependency pre-bundling) can take far longer
 * than --wait, which used to capture an empty page.
 */
async function waitForMount(cdp) {
  const mountTimeout = 60000;
  const startedAt = Date.now();
  while (Date.now() - startedAt < mountTimeout) {
    const result = await cdp.send('Runtime.evaluate', {
      expression: "document.getElementById('root')?.childElementCount || 0",
      returnByValue: true,
    });
    if (result.result?.value > 0) return;
    await delay(200);
  }
  console.warn('warning: #root stayed empty; the capture may be blank');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  mkdirSync(options.out, { recursive: true });
  const [width, height] = options.size.split('x').map(Number);
  const server = await startVite();
  const browser = await launchEdge(findEdge());
  const cdp = await connectCdp(browser.pageSocketUrl);
  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: options.scale, mobile: true });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await cdp.send('Emulation.setUserAgentOverride', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    });
    for (const shot of options.shots) {
      await cdp.send('Page.navigate', { url: 'about:blank' });
      await delay(100);
      await cdp.send('Page.navigate', { url: baseUrl });
      await delay(300);
      await cdp.send('Runtime.evaluate', { expression: 'localStorage.clear()' });
      if (options.scheme) {
        const saved = JSON.stringify(JSON.stringify({ scheme: options.scheme }));
        await cdp.send('Runtime.evaluate', { expression: `localStorage.setItem('unify-companion:state', ${saved})` });
      }
      await cdp.send('Page.navigate', { url: baseUrl + shot.suffix });
      await waitForMount(cdp);
      await delay(options.wait);
      if (options.eval) {
        const result = await cdp.send('Runtime.evaluate', { expression: options.eval, awaitPromise: true, returnByValue: true });
        console.log('eval:', result.exceptionDetails ? result.exceptionDetails.exception?.description : JSON.stringify(result.result.value));
        await delay(options.after);
      }
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const file = join(options.out, `${shot.name}.png`);
      writeFileSync(file, Buffer.from(data, 'base64'));
      console.log(`wrote ${file}`);
    }
  } finally {
    watchdog();
    cdp.close();
    browser.child.kill();
    await server?.close();
    await delay(500);
    try {
      rmSync(profileDirectory, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // Edge still holds a file; the temp folder is harmless.
    }
  }
}

// Vite's close can hang on Windows after the captures are written, so exit explicitly.
const watchdog = () => setTimeout(() => process.exit(process.exitCode), 5000).unref();

main().then(() => process.exit(), error => {
  console.error(error);
  process.exit(1);
});
