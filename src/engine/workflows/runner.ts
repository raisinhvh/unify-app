/** Runs workflow scripts and turns their line protocol into bounded, throttled card snapshots. */
import { spawn, execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import type { SidebarMedia } from '../sidebar/view';
import { WORKFLOW_LIMITS, WORKFLOW_LINE_PREFIX } from './types';
import type { WorkflowElement, WorkflowElementInput, WorkflowManifest, WorkflowRun, WorkflowScriptMessage } from './types';

export interface WorkflowRunOptions {
  run: WorkflowRun;
  manifest: WorkflowManifest;
  inputs: Record<string, unknown>;
  cwd: string;
  extensionPath: string;
  nodePath?: string;
  /** Extra environment for the script, applied over the inherited environment (e.g. CLAUDE_CONFIG_DIR). */
  env?: Record<string, string>;
  onSnapshot: (run: WorkflowRun) => void;
  resolveMedia: (path: string) => Promise<SidebarMedia | undefined> | SidebarMedia | undefined;
}

export interface WorkflowProcess {
  run: WorkflowRun;
  finished: Promise<WorkflowRun>;
  outputs?: Record<string, unknown>;
  cancel(): void;
}

function commandFor(manifest: WorkflowManifest, entry: string, nodePath?: string): { command: string; args: string[] } {
  switch (manifest.runtime) {
    case 'python': return { command: 'python', args: ['-u', entry] };
    case 'node': return { command: nodePath || process.execPath, args: [entry] };
    case 'bash': return { command: 'bash', args: [entry] };
    case 'powershell': return { command: process.platform === 'win32' ? 'powershell' : 'pwsh', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', entry] };
    case 'luau': return { command: 'lune', args: ['run', entry] };
  }
}

export function workflowCommand(manifest: WorkflowManifest, folder: string, nodePath?: string): string {
  const { command, args } = commandFor(manifest, resolve(folder, manifest.entry), nodePath);
  return [command, ...args].map(part => /\s/.test(part) ? JSON.stringify(part) : part).join(' ');
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => undefined);
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ } }
  }
}

const text = (value: unknown, limit: number = WORKFLOW_LIMITS.textChars): string => String(value ?? '').slice(0, limit);

/** Clamp the entire element before it enters a persisted timeline. */
function clamp(element: WorkflowElementInput): WorkflowElementInput | undefined {
  if (!element || typeof element !== 'object') return undefined;
  const e = element as WorkflowElementInput;
  switch (e.type) {
    case 'text': return { ...e, text: text(e.text) };
    case 'notice': return { ...e, text: text(e.text) };
    case 'steps': return { ...e, items: (e.items || []).slice(0, WORKFLOW_LIMITS.steps).map(s => ({ ...s, label: text(s.label), children: s.children?.slice(0, WORKFLOW_LIMITS.subSteps) })) };
    case 'gallery': return { ...e, items: (e.items || []).slice(0, WORKFLOW_LIMITS.galleryItems) };
    case 'candidates': return { ...e, items: (e.items || []).slice(0, WORKFLOW_LIMITS.candidateItems) };
    case 'stats': return { ...e, items: (e.items || []).slice(0, WORKFLOW_LIMITS.statItems).map(s => ({ ...s, trend: s.trend?.slice(-WORKFLOW_LIMITS.trendPoints) })) };
    case 'items': return { ...e, items: (e.items || []).slice(-WORKFLOW_LIMITS.queueItems) };
    case 'table': return { ...e, columns: (e.columns || []).slice(0, WORKFLOW_LIMITS.tableColumns), rows: (e.rows || []).slice(0, WORKFLOW_LIMITS.tableRows).map(row => row.slice(0, WORKFLOW_LIMITS.tableColumns)) };
    case 'properties': return { ...e, items: (e.items || []).slice(0, WORKFLOW_LIMITS.propertyItems) };
    case 'files': return { ...e, items: (e.items || []).slice(0, WORKFLOW_LIMITS.fileItems) };
    case 'chart': return { ...e, series: (e.series || []).slice(0, WORKFLOW_LIMITS.chartSeries).map(s => ({ ...s, points: (s.points || []).slice(-WORKFLOW_LIMITS.chartPoints) })) };
    case 'code': return { ...e, text: text(e.text, 20000).split('\n').slice(0, WORKFLOW_LIMITS.codeLines).join('\n') };
    case 'row': {
      const items = (e.items || []).slice(0, 2).map(clamp);
      return items.length === 2 && items.every(Boolean) ? { type: 'row', items: items as [WorkflowElementInput, WorkflowElementInput] } : undefined;
    }
    case 'progress': case 'preview': case 'compare': return e;
    default: return undefined;
  }
}

async function mediaElement(element: WorkflowElementInput, cwd: string, media: WorkflowRunOptions['resolveMedia']): Promise<WorkflowElement | undefined> {
  const file = async (path: string): Promise<SidebarMedia | undefined> => typeof path === 'string' ? media(resolve(cwd, path)) : undefined;
  switch (element.type) {
    case 'preview': { const src = await file(element.src); return src ? { ...element, src } : undefined; }
    case 'compare': { const before = await file(element.before); const after = await file(element.after); return before && after ? { ...element, before, after } : undefined; }
    case 'gallery': { const items = (await Promise.all(element.items.map(async item => ({ ...item, src: await file(item.src) })))).filter(item => !!item.src); return { ...element, items: items as Extract<WorkflowElement, { type: 'gallery' }>['items'] }; }
    case 'candidates': { const items = (await Promise.all(element.items.map(async item => ({ ...item, src: await file(item.src) })))).filter(item => !!item.src); return { ...element, items: items as Extract<WorkflowElement, { type: 'candidates' }>['items'] }; }
    case 'row': { const a = await mediaElement(element.items[0], cwd, media); const b = await mediaElement(element.items[1], cwd, media); return a && b ? { type: 'row', items: [a, b] } : undefined; }
    default: return element as WorkflowElement;
  }
}

export function startWorkflow(options: WorkflowRunOptions): WorkflowProcess {
  const { run, manifest, inputs, cwd, extensionPath, onSnapshot, resolveMedia } = options;
  const helpers = join(extensionPath, 'media', 'skills', 'unify-workflows', 'helpers');
  // PYTHONDONTWRITEBYTECODE: a __pycache__ written into the workflow folder would change its trust hash after the first run.
  const environment = { ...process.env, ...options.env, UNIFY_WORKFLOW_RUN_ID: run.runId, UNIFY_WORKFLOW_INPUTS: JSON.stringify(inputs), UNIFY_WORKFLOW_RUN_DIR: run.runDir, UNIFY_WORKFLOW_DIR: run.path, UNIFY_PROJECT_DIR: cwd === run.runDir ? '' : cwd, UNIFY_WORKFLOW_HELPERS: helpers, PYTHONUNBUFFERED: '1', PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8', PYTHONPATH: [helpers, process.env.PYTHONPATH].filter(Boolean).join(delimiter), NODE_PATH: [helpers, process.env.NODE_PATH].filter(Boolean).join(delimiter), LUA_PATH: [helpers, process.env.LUA_PATH].filter(Boolean).join(';'), ELECTRON_RUN_AS_NODE: manifest.runtime === 'node' && !options.nodePath ? '1' : process.env.ELECTRON_RUN_AS_NODE };
  const logFile = createWriteStream(join(run.runDir, 'log.txt'), { flags: 'a' });
  let lastPost = 0;
  let postTimer: NodeJS.Timeout | undefined;
  let cancelled = false;
  let timedOut = false;
  let lastError = '';
  let result: Extract<WorkflowScriptMessage, { op: 'result' }> | undefined;
  const liveAt = new Map<string, number>();
  const snapshot = (immediate = false): void => {
    if (immediate || Date.now() - lastPost >= 125) {
      if (postTimer) clearTimeout(postTimer);
      postTimer = undefined;
      lastPost = Date.now();
      onSnapshot({ ...run, elements: run.elements.map(item => ({ ...item })), log: [...run.log] });
    } else if (!postTimer) postTimer = setTimeout(() => snapshot(true), 125 - (Date.now() - lastPost));
  };
  const log = (line: string, error = false): void => {
    logFile.write(`${error ? '[stderr] ' : ''}${line}\n`);
    run.log.push({ text: line.slice(0, 4000), ...(error ? { error: true } : {}) });
    run.logTotal++;
    if (run.log.length > WORKFLOW_LIMITS.logLines) run.log.shift();
    if (error) lastError = line;
    snapshot();
  };
  const processLine = async (line: string, error: boolean): Promise<void> => {
    if (error || !line.startsWith(WORKFLOW_LINE_PREFIX)) { log(line, error); return; }
    let message: WorkflowScriptMessage;
    try { message = JSON.parse(line.slice(WORKFLOW_LINE_PREFIX.length)); } catch { log(`Invalid workflow message: ${line}`, true); return; }
    if (!message || typeof message !== 'object') { log(`Invalid workflow message: ${line}`, true); return; }
    switch (message.op) {
      case 'set': {
        if (typeof message.id !== 'string' || !message.id || message.id.length > 100) { log('Invalid workflow element id', true); return; }
        const index = run.elements.findIndex(item => item.id === message.id);
        if (index < 0 && run.elements.length >= WORKFLOW_LIMITS.elements) return;
        if (message.element?.type === 'preview' && message.element.live) {
          const last = liveAt.get(message.id) || 0;
          if (Date.now() - last < 500) return;
          liveAt.set(message.id, Date.now());
        }
        const bounded = clamp(message.element);
        const element = bounded && await mediaElement(bounded, cwd, resolveMedia);
        if (!element) return;
        if (index < 0) run.elements.push({ id: message.id, element });
        else run.elements[index] = { id: message.id, element };
        snapshot();
        return;
      }
      case 'remove': run.elements = run.elements.filter(item => item.id !== message.id); snapshot(); return;
      case 'log': run.logHidden = !!message.hidden; snapshot(); return;
      case 'result': result = message; return;
      default: log(`Unknown workflow message: ${line}`, true);
    }
  };
  const command = commandFor(manifest, resolve(run.path, manifest.entry), options.nodePath);
  const child = spawn(command.command, command.args, { cwd, env: environment, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  let queue = Promise.resolve();
  const collect = (chunk: Buffer, error: boolean): void => {
    const data = (error ? stderr : stdout) + chunk.toString('utf8');
    const lines = data.split(/\r?\n/);
    if (error) stderr = lines.pop() || ''; else stdout = lines.pop() || '';
    for (const line of lines) queue = queue.then(() => processLine(line, error));
  };
  child.stdout.on('data', chunk => collect(chunk, false));
  child.stderr.on('data', chunk => collect(chunk, true));
  const timeoutMinutes = typeof manifest.timeoutMinutes === 'number' && manifest.timeoutMinutes > 0 ? manifest.timeoutMinutes : 60;
  const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, timeoutMinutes * 60_000);
  const handle: WorkflowProcess = { run, finished: undefined as unknown as Promise<WorkflowRun>, cancel: () => { if (run.state !== 'running') return; cancelled = true; killTree(child.pid); } };
  const finished = new Promise<WorkflowRun>(resolveFinished => {
    child.once('error', error => { log(error.message, true); });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (stdout) queue = queue.then(() => processLine(stdout, false));
      if (stderr) queue = queue.then(() => processLine(stderr, true));
      void queue.then(() => {
        handle.outputs = result?.outputs;
        run.exitCode = code ?? (cancelled || timedOut ? -1 : 1);
        run.endedAt = Date.now();
        run.state = cancelled ? 'cancelled' : timedOut || result?.ok === false || run.exitCode !== 0 ? 'failed' : 'done';
        run.summary = timedOut ? 'Workflow timed out' : result?.summary || (run.state === 'failed' ? lastError || `Exit code ${run.exitCode}` : run.state === 'cancelled' ? 'Cancelled' : 'Done');
        if (postTimer) clearTimeout(postTimer);
        snapshot(true);
        logFile.end(() => resolveFinished(run));
      });
    });
  });
  snapshot(true);
  handle.finished = finished;
  return handle;
}
