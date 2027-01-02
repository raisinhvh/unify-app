import sceneServer from './sceneServer.py';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { existsSync } from 'node:fs';
import { readFile, readdir, mkdir, writeFile, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { terminateProcessTree } from '../runtime/cancellation';
import { SCENE_REPLY_PREFIX, type BlenderState, type SceneCommand, type SceneReply, type SceneSession } from './types';
import type { BlenderLauncher } from './ports';

async function listDirs(dir: string): Promise<string[]> {
  try { return (await readdir(dir, { withFileTypes: true })).filter(item => item.isDirectory()).map(item => item.name); }
  catch { return []; }
}

/** Keep discovery aligned with the installed Blender toolpack. */
export async function blenderCandidates(): Promise<string[]> {
  const found: string[] = [];
  if (process.env.UNIFY_BLENDER_PATH) found.push(process.env.UNIFY_BLENDER_PATH);
  if (process.platform === 'win32') {
    const bases = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')].filter((base): base is string => !!base);
    for (const base of bases) {
      const root = join(base, 'Blender Foundation');
      const versions = (await listDirs(root)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const version of versions) found.push(join(root, version, 'blender.exe'));
    }
    for (const steam of ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam']) {
      const libraries = [steam];
      try {
        const vdf = await readFile(join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8');
        for (const match of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libraries.push(match[1].replace(/\\\\/g, '\\'));
      } catch { /* No Steam installation here. */ }
      for (const library of libraries) found.push(join(library, 'steamapps', 'common', 'Blender', 'blender.exe'));
    }
  } else if (process.platform === 'darwin') {
    found.push('/Applications/Blender.app/Contents/MacOS/Blender', join(homedir(), 'Applications', 'Blender.app', 'Contents', 'MacOS', 'Blender'));
  } else {
    for (const dir of (process.env.PATH ?? '').split(delimiter)) if (dir) found.push(join(dir, 'blender'));
    found.push('/snap/bin/blender', '/usr/bin/blender');
  }
  return [...new Set(found)].filter(path => existsSync(path));
}

function executable(path: string): string {
  const file = process.platform === 'darwin' && path.toLowerCase().endsWith('.app') ? join(path, 'Contents', 'MacOS', 'Blender') : path;
  if (!/^blender(\.exe)?$/i.test(basename(file)) || !existsSync(file)) throw new Error(`Choose a Blender executable, not ${path}.`);
  return file;
}

async function atomicFile(path: string, text: string): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true });
  const temporary = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await writeFile(temporary, text, 'utf8');
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

function version(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(path, ['--version'], { timeout: 20_000, windowsHide: true }, (error, stdout) => {
      if (error) return reject(new Error(`Blender could not start: ${error.message}`));
      const match = /\bBlender\s+(\d+)\.(\d+)/.exec(stdout);
      if (!match || Number(match[1]) < 4 || (Number(match[1]) === 4 && Number(match[2]) < 2)) {
        return reject(new Error('Blender 4.2 or newer is required.'));
      }
      resolve(path);
    });
  });
}

const timeoutFor: Record<SceneCommand['op'], number> = { open: 120_000, run: 120_000, capture: 120_000, save: 60_000, render: 900_000, frames: 3_600_000 };

type Pending = { id: number; command: SceneCommand; timeoutMs: number; resolve: (reply: SceneReply) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> };

function session(child: ChildProcess, log: (line: string) => void): Promise<SceneSession> {
  return new Promise((resolve, reject) => {
    const stdout = new StringDecoder('utf8');
    const stderr = new StringDecoder('utf8');
    const recent: string[] = [];
    const queue: Pending[] = [];
    let active: Pending | undefined;
    let nextId = 1;
    let ready = false;
    let alive = true;
    let outBuffer = '';
    let errBuffer = '';
    const remember = (line: string): void => {
      if (!line) return;
      recent.push(line.slice(0, 500));
      if (recent.length > 12) recent.shift();
      log(line);
    };
    const diagnostic = (intro: string): Error => new Error(`${intro}${recent.length ? `\n${recent.slice(-6).join('\n')}` : ''}`);
    const fail = (error: Error): void => {
      if (!alive) return;
      alive = false;
      clearTimeout(readyTimer);
      if (!ready) reject(error);
      if (active) {
        clearTimeout(active.timer);
        active.reject(error);
        active = undefined;
      }
      for (const item of queue.splice(0)) item.reject(error);
    };
    const dispatch = (): void => {
      if (!alive || !ready || active || !queue.length) return;
      active = queue.shift()!;
      const item = active;
      item.timer = setTimeout(() => {
        const seconds = Math.ceil(item.timeoutMs / 1000);
        fail(diagnostic(`The ${item.command.op === 'run' ? 'script' : item.command.op} ran for more than ${seconds} seconds, so Blender was restarted.`));
        terminateProcessTree(child);
      }, item.timeoutMs);
      child.stdin?.write(JSON.stringify({ id: item.id, ...item.command }) + '\n', error => {
        if (error) {
          fail(diagnostic(`Blender could not receive a command: ${error.message}`));
          terminateProcessTree(child);
        }
      });
    };
    const handle = (line: string): void => {
      if (!line.startsWith(SCENE_REPLY_PREFIX)) return remember(line);
      let reply: SceneReply;
      try { reply = JSON.parse(line.slice(SCENE_REPLY_PREFIX.length)) as SceneReply; }
      catch { return remember('Blender sent an invalid reply.'); }
      if (!ready) {
        if (reply.id !== 0 || !reply.ok) return;
        ready = true;
        clearTimeout(readyTimer);
        resolve(api);
        dispatch();
      } else if (active && reply.id === active.id) {
        const item = active;
        active = undefined;
        clearTimeout(item.timer);
        item.resolve(reply);
        dispatch();
      }
    };
    const readyTimer = setTimeout(() => {
      fail(diagnostic('Blender did not become ready within 60 seconds.'));
      terminateProcessTree(child);
    }, 60_000);
    const api: SceneSession = {
      get alive() { return alive; },
      send(command, timeoutMs) {
        if (!alive) return Promise.reject(diagnostic('Blender has stopped.'));
        return new Promise<SceneReply>((resolveItem, rejectItem) => {
          queue.push({ id: nextId++, command, timeoutMs: timeoutMs ?? timeoutFor[command.op], resolve: resolveItem, reject: rejectItem });
          dispatch();
        });
      },
      async close() {
        if (!alive) return;
        child.stdin?.end();
        let waitTimer: ReturnType<typeof setTimeout> | undefined;
        await new Promise<void>(done => {
          child.once('close', done);
          waitTimer = setTimeout(done, 3000);
        });
        clearTimeout(waitTimer);
        if (alive) {
          fail(diagnostic('Blender was closed.'));
          terminateProcessTree(child);
        }
      },
    };
    child.stdout?.on('data', (chunk: Buffer) => {
      outBuffer += stdout.write(chunk);
      let newline = outBuffer.indexOf('\n');
      while (newline !== -1) {
        handle(outBuffer.slice(0, newline).replace(/\r$/, ''));
        outBuffer = outBuffer.slice(newline + 1);
        newline = outBuffer.indexOf('\n');
      }
      if (outBuffer.length > 1_000_000) {
        remember(outBuffer.slice(0, 500));
        outBuffer = '';
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      errBuffer += stderr.write(chunk);
      const lines = errBuffer.split(/\r?\n/);
      errBuffer = lines.pop() ?? '';
      for (const line of lines) remember(line);
      if (errBuffer.length > 1_000_000) errBuffer = errBuffer.slice(-500);
    });
    child.on('error', error => fail(diagnostic(`Blender could not start: ${error.message}`)));
    child.on('close', (code, signal) => {
      if (outBuffer) remember(outBuffer);
      if (errBuffer) remember(errBuffer);
      fail(diagnostic(`Blender stopped unexpectedly (${signal ?? `exit ${code}`}).`));
    });
  });
}

/** The injectable command is only for protocol tests; normal starts always use a validated Blender. */
export function createBlenderLauncher(options: {
  dataFolder: string;
  log(line: string): void;
  spawnCommand?: { executable: string; args: string[] };
}): BlenderLauncher {
  const saved = join(options.dataFolder, 'blender.json');
  const find = async (): Promise<BlenderState> => {
    try {
      const remembered = JSON.parse(await readFile(saved, 'utf8')) as { path?: string };
      if (remembered.path && existsSync(remembered.path)) return { path: remembered.path };
    } catch { /* No remembered executable. */ }
    return { path: (await blenderCandidates())[0] };
  };
  return {
    find,
    async choose(path) {
      const file = await version(executable(path));
      await atomicFile(saved, JSON.stringify({ path: file }));
      return { path: file };
    },
    async start(folder) {
      const selected = options.spawnCommand ? options.spawnCommand.executable : (await find()).path;
      if (!selected) throw new Error('Blender 4.2 or newer was not found on this computer. Make the picture another way, or ask the user to install Blender.');
      const scriptPath = join(options.dataFolder, 'runtime', 'sceneServer.py');
      let previous: string | undefined;
      try { previous = await readFile(scriptPath, 'utf8'); } catch { /* Install the first copy. */ }
      if (previous !== sceneServer) await atomicFile(scriptPath, sceneServer);
      const args = options.spawnCommand?.args ?? ['--background', '--factory-startup', '--disable-autoexec', '--python', scriptPath];
      const child = spawn(selected, args, { cwd: folder, windowsHide: true, shell: false, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
      return session(child, options.log);
    },
  };
}
