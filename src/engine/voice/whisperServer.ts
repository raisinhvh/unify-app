/**
 * whisper.cpp kept running with its model loaded, so a phrase takes a fraction of a second instead of a full start
 * each time. Live dictation transcribes the same phrase again and again while it is spoken.
 *
 * It listens on 127.0.0.1 behind a random path, starts on first use and quits after a few idle minutes.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { cpus } from 'node:os';
import { dirname } from 'node:path';
import { terminateProcessTree } from '../runtime/cancellation';
import { SAMPLE_RATE } from './segmenter';
import type { WhisperEngine } from './whisperInstall';

const READY_TIMEOUT = 20_000;
const TRANSCRIBE_TIMEOUT = 60_000;
const IDLE_TIMEOUT = 5 * 60_000;
/** Whisper misses or invents words when a clip starts or ends mid-sound, so each gets silence on both sides. */
const PAD_SAMPLES = SAMPLE_RATE * 0.3;
const FULL_CONTEXT = 1500;

interface RunningServer {
  child: ChildProcess;
  url: string;
  exited: boolean;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/** `samples` as a 16-bit mono WAV file, padded with silence. */
export function waveFile(samples: Int16Array): Buffer {
  const bytes = (samples.length + PAD_SAMPLES * 2) * 2;
  const file = Buffer.alloc(44 + bytes);
  file.write('RIFF', 0);
  file.writeUInt32LE(36 + bytes, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(SAMPLE_RATE, 24);
  file.writeUInt32LE(SAMPLE_RATE * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write('data', 36);
  file.writeUInt32LE(bytes, 40);
  Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).copy(file, 44 + PAD_SAMPLES * 2);
  return file;
}

/** Whisper pads audio to 30 s. Encoding only the part that has sound makes short phrases several times faster. */
function audioContext(samples: number, live: boolean): number {
  const seconds = samples / SAMPLE_RATE + 0.6;
  return Math.min(FULL_CONTEXT, Math.max(live ? 384 : 768, Math.ceil(seconds * 50) + 64));
}

export class WhisperServer {
  private starting?: Promise<RunningServer>;
  private running?: RunningServer;
  private idleTimer?: NodeJS.Timeout;
  private active = 0;
  private disposed = false;

  public constructor(private readonly engine: WhisperEngine) {}

  /** Loads the model ahead of the first phrase. Failures show up when transcribing. */
  public warm(): void {
    void this.server().then(() => this.restIfIdle(), () => undefined);
  }

  public async transcribe(samples: Int16Array, live: boolean): Promise<string> {
    clearTimeout(this.idleTimer);
    this.active++;
    try {
      const server = await this.server();
      try {
        return await this.request(server, samples, live);
      } catch (error) {
        // A crashed server gets one fresh start; a slow or refused request does not.
        if (!server.exited || this.disposed) throw error;
        return await this.request(await this.server(), samples, live);
      }
    } finally {
      this.active--;
      this.restIfIdle();
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.quit();
  }

  private restIfIdle(): void {
    clearTimeout(this.idleTimer);
    if (this.active || this.disposed) return;
    this.idleTimer = setTimeout(() => this.quit(), IDLE_TIMEOUT);
    this.idleTimer.unref();
  }

  private quit(): void {
    clearTimeout(this.idleTimer);
    const server = this.running;
    this.running = undefined;
    this.starting = undefined;
    if (server && !server.exited) terminateProcessTree(server.child);
  }

  private server(): Promise<RunningServer> {
    if (this.starting && !this.running?.exited) return this.starting;
    const starting = this.launch();
    this.starting = starting;
    starting.catch(() => {
      if (this.starting === starting) this.starting = undefined;
    });
    return starting;
  }

  private async launch(): Promise<RunningServer> {
    this.running = undefined;
    const port = await freePort();
    if (this.disposed) throw new Error('Voice input was closed.');
    const path = `/${randomBytes(18).toString('hex')}`;
    const threads = String(Math.max(1, Math.min(8, cpus().length - 1)));
    const child = spawn(
      this.engine.server,
      ['-m', this.engine.model, '--host', '127.0.0.1', '--port', String(port), '--request-path', path, '-t', threads, '-l', 'en', '-nt', '-sns', '-ng'],
      { cwd: dirname(this.engine.server), windowsHide: true, stdio: 'ignore' },
    );
    const server: RunningServer = { child, url: `http://127.0.0.1:${port}${path}`, exited: false };
    this.running = server;
    let failure: Error | undefined;
    child.on('error', error => { failure = error; server.exited = true; });
    child.on('exit', () => { server.exited = true; });
    const deadline = Date.now() + READY_TIMEOUT;
    while (Date.now() < deadline) {
      if (server.exited) throw new Error(`Whisper could not start${failure ? `: ${failure.message}` : '.'}`);
      try {
        const response = await fetch(`${server.url}/`, { signal: AbortSignal.timeout(2_000) });
        await response.arrayBuffer();
        return server;
      } catch {
        await new Promise(resolve => setTimeout(resolve, 40));
      }
    }
    terminateProcessTree(child);
    throw new Error('Whisper took too long to start.');
  }

  private async request(server: RunningServer, samples: Int16Array, live: boolean): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([waveFile(samples) as unknown as BlobPart]), 'phrase.wav');
    form.append('response_format', 'json');
    form.append('temperature', '0');
    form.append('audio_ctx', String(audioContext(samples.length, live)));
    const response = await fetch(`${server.url}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT) });
    if (!response.ok) throw new Error(`Whisper answered ${response.status}.`);
    const result = await response.json() as { text?: unknown; error?: unknown };
    if (typeof result.text !== 'string') throw new Error(typeof result.error === 'string' ? result.error : 'Whisper sent no text.');
    return result.text;
  }
}
