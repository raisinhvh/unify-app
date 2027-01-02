import { fork, type ChildProcess } from 'node:child_process';

export interface SpeechDevice {
  deviceType: 'cpu' | 'gpu' | 'igpu' | 'accel' | 'unknown';
  /** Bytes. There is no free figure: what Vulkan reports as free ignores other programs. */
  memoryTotal: number;
}

export type SpeechJob =
  | { type: 'devices'; binding: string }
  | { type: 'load'; binding: string; model: string; role: 'detector' | 'transcriber' }
  | { type: 'reset' }
  | { type: 'detect'; samples: Int16Array }
  | { type: 'transcribe'; samples: Int16Array };
export interface SpeechRequest { id: number; job: SpeechJob }
export interface SpeechReply { id: number; value?: unknown; error?: string }

interface Waiting {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

/** One speech worker. A request that times out ends the process, since native code can't be interrupted. */
export class SpeechProcess {
  private readonly child: ChildProcess;
  private readonly waiting = new Map<number, Waiting>();
  private requests = 0;
  private ended = false;

  public constructor(workerPath: string) {
    this.child = fork(workerPath, [], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      execArgv: [],
      serialization: 'advanced', // keeps audio as typed arrays
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      windowsHide: true,
    });
    this.child.on('message', reply => this.receive(reply as SpeechReply));
    this.child.on('error', error => this.end(`The speech process failed: ${error.message}`));
    this.child.on('exit', code => this.end(`The speech process exited with code ${code}.`));
  }

  public get alive(): boolean {
    return !this.ended;
  }

  public request<Value>(job: SpeechJob, timeout: number): Promise<Value> {
    return new Promise<Value>((resolve, reject) => {
      if (this.ended) {
        reject(new Error('The speech process has ended.'));
        return;
      }
      const id = ++this.requests;
      const timer = setTimeout(() => this.end('The speech process took too long.'), timeout);
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.child.send({ id, job } satisfies SpeechRequest, error => {
        if (error) this.end(`The speech process failed: ${error.message}`);
      });
    });
  }

  public dispose(): void {
    this.end('The speech process was closed.');
  }

  private receive(reply: SpeechReply): void {
    const waiting = this.waiting.get(reply.id);
    if (!waiting) return;
    this.waiting.delete(reply.id);
    clearTimeout(waiting.timer);
    if (reply.error === undefined) waiting.resolve(reply.value);
    else waiting.reject(new Error(reply.error));
  }

  private end(reason: string): void {
    if (this.ended) return;
    this.ended = true;
    this.child.kill();
    for (const { reject, timer } of this.waiting.values()) {
      clearTimeout(timer);
      reject(new Error(reason));
    }
    this.waiting.clear();
  }
}
