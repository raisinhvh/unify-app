/** Finds the video programs, runs them without a shell and owns every process it starts. */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { installPackage, packageCommandFor } from '../hub/packages';
import type { VideoState } from './types';

export interface RunOptions {
  signal?: AbortSignal;
  onProgress?: (part: number) => void;
  duration?: number;
  input?: Buffer;
  output?: (chunk: Buffer) => void;
  onStderr?: (chunk: Buffer) => void;
  maxOutput?: number;
}

export class VideoPrograms {
  private located?: { ffmpeg: string; ffprobe: string };
  private readonly children = new Set<ChildProcessWithoutNullStreams>();
  private stopped = false;
  constructor(private readonly dataFolder: string, private readonly log: (line: string) => void = () => {}) {}

  private candidates(): string[] {
    const folders = (process.env.PATH ?? '').split(delimiter);
    if (process.platform === 'win32') {
      const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
      folders.push(join(local, 'Microsoft', 'WinGet', 'Links'), join(local, 'Programs', 'ffmpeg', 'bin'));
      for (const root of [join(local, 'Microsoft', 'WinGet', 'Packages'), 'C:\\Program Files', 'C:\\ffmpeg']) {
        if (!existsSync(root)) continue;
        folders.push(root, join(root, 'bin'));
        try {
          for (const entry of readdirSync(root)) {
            if (/ffmpeg|gyan/i.test(entry)) {
              const install = join(root, entry);
              folders.push(install, join(install, 'bin'));
              try {
                for (const nested of readdirSync(install)) {
                  if (/ffmpeg/i.test(nested)) folders.push(join(install, nested, 'bin'));
                }
              } catch { /* This is an executable, not a folder. */ }
            }
          }
        } catch { /* A protected installation folder. */ }
      }
    } else folders.push('/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', '/opt/local/bin', join(homedir(), '.local', 'bin'));
    folders.push(join(this.dataFolder, 'ffmpeg', 'bin'), join(this.dataFolder, 'ffmpeg'));
    return [...new Set(folders.filter(Boolean))];
  }

  async paths(refresh = false): Promise<{ ffmpeg: string; ffprobe: string } | undefined> {
    if (!refresh && this.located && existsSync(this.located.ffmpeg) && existsSync(this.located.ffprobe)) return this.located;
    this.located = undefined;
    const extension = process.platform === 'win32' ? '.exe' : '';
    const folders = this.candidates();
    for (const folder of folders) {
      const ffmpeg = join(folder, `ffmpeg${extension}`);
      const ffprobe = join(folder, `ffprobe${extension}`);
      if (existsSync(ffmpeg) && existsSync(ffprobe)) return this.located = { ffmpeg, ffprobe };
    }
    return undefined;
  }

  async find(): Promise<VideoState> {
    const paths = (process.env.PATH ?? '').split(delimiter);
    const installer = process.platform === 'win32' ? 'winget.exe' : 'brew';
    if (process.platform === 'win32') paths.push(join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Microsoft', 'WindowsApps'));
    if (process.platform === 'darwin') paths.push('/opt/homebrew/bin', '/usr/local/bin');
    return {
      ready: !!(await this.paths()),
      canInstall: (process.platform === 'win32' || process.platform === 'darwin') && paths.some(folder => folder && existsSync(join(folder, installer))),
    };
  }

  async install(): Promise<VideoState> {
    const command = packageCommandFor(process.platform === 'win32' ? { winget: 'Gyan.FFmpeg' } : { brew: 'ffmpeg' });
    if (!command || (process.platform !== 'win32' && process.platform !== 'darwin')) throw new Error('Automatic video tools installation is not available here.');
    const result = await installPackage(command);
    if (!result.ok) throw new Error(`Video tools could not be installed: ${result.lastLine ?? 'the installer stopped'}`);
    const found = await this.paths(true);
    if (!found) throw new Error('Video tools were installed but could not be found. Restart Unify and try again.');
    return this.find();
  }

  async run(program: 'ffmpeg' | 'ffprobe', args: string[], task: string, options: RunOptions = {}): Promise<Buffer> {
    if (this.stopped) throw new Error('Video work was stopped.');
    const paths = await this.paths();
    if (!paths) throw new Error('Video tools are missing. Install video tools to use recordings.');
    if (options.signal?.aborted) throw new Error('Video work was stopped.');
    const executable = paths[program];
    return new Promise<Buffer>((resolve, reject) => {
      const child = spawn(executable, ['-hide_banner', ...(program === 'ffmpeg' ? ['-nostdin'] : []), ...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      this.children.add(child);
      let stderr = '';
      let progress = '';
      let size = 0;
      const output: Buffer[] = [];
      let failed = false;
      const abort = (): void => { failed = true; child.kill('SIGKILL'); };
      options.signal?.addEventListener('abort', abort, { once: true });
      child.stdout.on('data', (part: Buffer) => {
        if (options.output) options.output(part);
        else {
          size += part.length;
          if (size > (options.maxOutput ?? 16_000_000)) { failed = true; child.kill('SIGKILL'); return; }
          output.push(part);
        }
        if (options.onProgress) {
          progress = (progress + part.toString('utf8')).slice(-8192);
          const lines = progress.split(/\r?\n/);
          progress = lines.pop() ?? '';
          for (const line of lines) {
            const match = /^(?:out_time_ms|out_time_us)=(\d+)/.exec(line);
            if (match && options.duration) options.onProgress(Math.min(1, Number(match[1]) / (options.duration * 1_000_000)));
          }
        }
      });
      child.stderr.on('data', (part: Buffer) => { stderr = (stderr + part.toString('utf8')).slice(-5000); options.onStderr?.(part); });
      child.stdin.on('error', () => {});
      if (options.input) child.stdin.end(options.input);
      else child.stdin.end();
      child.on('error', error => {
        this.children.delete(child);
        options.signal?.removeEventListener('abort', abort);
        reject(new Error(`${task} could not start: ${error.message}`));
      });
      child.on('close', code => {
        this.children.delete(child);
        options.signal?.removeEventListener('abort', abort);
        if (failed || options.signal?.aborted || this.stopped) return reject(new Error('Video work was stopped.'));
        if (code !== 0) {
          const detail = stderr.trim().split('\n').slice(-3).join(' ').slice(-420);
          this.log(`${basename(executable)} ${task}: ${detail}`);
          return reject(new Error(`${task} failed${detail ? `: ${detail}` : ''}`));
        }
        resolve(Buffer.concat(output));
      });
    });
  }

  async start(program: 'ffmpeg' | 'ffprobe', args: string[]): Promise<ChildProcessWithoutNullStreams> {
    const paths = await this.paths();
    if (!paths || this.stopped) throw new Error('Video tools are missing or stopped.');
    const child = spawn(paths[program], ['-hide_banner', ...(program === 'ffmpeg' ? ['-nostdin'] : []), ...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.children.add(child);
    // Without listeners a program that stops early would take Unify down with it.
    child.on('error', error => this.log(`${program} could not start: ${error.message}`));
    child.stdin.on('error', () => {});
    child.on('close', () => this.children.delete(child));
    return child;
  }

  dispose(): void {
    this.stopped = true;
    for (const child of this.children) child.kill('SIGKILL');
    this.children.clear();
  }
}
