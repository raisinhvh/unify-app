/**
 * Picks what turns speech into text: Parakeet on a graphics card with room to spare, or small Whisper on the processor.
 *
 * Whisper is always there, so a download, a full graphics card or a driver crash never interrupts dictation. The
 * choice is checked again while dictating, and a phrase can start on one model and finish on the other.
 */
import type { Detect } from './dictation';
import { SAMPLE_RATE } from './segmenter';
import { installedParakeet, installedSpeechRuntime, installSpeechRuntime, type SpeechRuntime } from './speechInstall';
import { SpeechProcess, type SpeechDevice } from './speechProcess';
import { hasRoomForParakeet, videoMemory } from './videoMemory';
import type { VoiceModel } from './voiceModel';
import type { WhisperServer } from './whisperServer';
import { tidyWhisper } from './whisperText';

const CHECK_INTERVAL = 20_000;
const IDLE_TIMEOUT = 5 * 60_000;
/** After something failed (no network, old driver), a dictation this much later tries again. */
const RETRY_DELAY = 10 * 60_000;
/** The first start on a PC compiles programs for the graphics card, which takes half a minute or more. */
const PARAKEET_LOAD_TIMEOUT = 5 * 60_000;
const DETECTOR_LOAD_TIMEOUT = 30_000;
const DETECT_TIMEOUT = 2_000;
/** A graphics card shared with other programs stalls now and then. Whisper takes the phrase when one lasts longer. */
const LIVE_PATIENCE = 2_500;
const FINAL_PATIENCE = 5_000;
/** No answer for this long means it hangs. */
const PARAKEET_TIMEOUT = 60_000;
/** Parakeet now and then answers nothing for a short phrase, and hears it with a second of silence in front. */
const RETRY_SILENCE = SAMPLE_RATE;
const RETRY_LONGEST = SAMPLE_RATE * 5;

export interface VoiceEngineOptions {
  /** Folder for the speech runtime and its models. */
  root: string;
  workerPath: string;
  whisper: Pick<WhisperServer, 'warm' | 'transcribe'>;
  model(): VoiceModel;
  /** Downloads Parakeet, showing progress to the user. */
  installParakeet(): Promise<string>;
  log(message: string): void;
}

const describe = (error: unknown) => error instanceof Error ? error.message : String(error);

/** One model in its own process, started on demand. A failure pauses it instead of failing every phrase. */
class SpeechModel {
  public process?: SpeechProcess;
  private ready = false;
  private starting = false;
  private retryAt = 0;

  public constructor(
    private readonly name: string,
    private readonly workerPath: string,
    private readonly log: (message: string) => void,
  ) {}

  /** The process, once its model is loaded. */
  public get usable(): SpeechProcess | undefined {
    return this.ready && this.process?.alive ? this.process : undefined;
  }

  /** Runs `start` unless the model is already running, starting, or failed recently. */
  public async start(start: () => Promise<void>): Promise<void> {
    if (this.usable || this.starting || Date.now() < this.retryAt) return;
    this.starting = true;
    try {
      await start();
    } catch (error) {
      this.fail(error);
    } finally {
      this.starting = false;
    }
  }

  public async load(binding: string, model: string, role: 'detector' | 'transcriber', timeout: number): Promise<void> {
    this.stop();
    const process = new SpeechProcess(this.workerPath);
    this.process = process;
    try {
      await process.request({ type: 'load', binding, model, role }, timeout);
    } catch (error) {
      if (this.process === process) throw error;
    }
    // Otherwise it was stopped on purpose while loading.
    if (this.process === process) this.ready = true;
  }

  public fail(error: unknown): void {
    this.stop();
    this.retryAt = Date.now() + RETRY_DELAY;
    this.log(`${this.name} is not available: ${describe(error)}`);
  }

  public stop(): void {
    this.process?.dispose();
    this.process = undefined;
    this.ready = false;
  }

  /** Lets the next start try again at once after a failure. */
  public forgive(): void {
    this.retryAt = 0;
  }
}

export class VoiceEngine {
  private readonly detector: SpeechModel;
  private readonly parakeet: SpeechModel;
  /** The Parakeet process while it is behind on a phrase Whisper already took over. */
  private stalled?: SpeechProcess;
  private devices?: SpeechDevice[];
  private installing?: Promise<SpeechRuntime>;
  private checkTimer?: NodeJS.Timeout;
  private idleTimer?: NodeJS.Timeout;
  private checking = false;
  private listening = false;
  private disposed = false;

  public constructor(private readonly options: VoiceEngineOptions) {
    this.detector = new SpeechModel('The speech detector', options.workerPath, options.log);
    this.parakeet = new SpeechModel('Parakeet', options.workerPath, options.log);
  }

  /** Gets the models ready for a dictation. Returns at once; until they are, Whisper and loudness do the work. */
  public start(): void {
    clearTimeout(this.idleTimer);
    clearInterval(this.checkTimer);
    this.listening = true;
    const detector = this.detector.usable;
    if (detector) void detector.request({ type: 'reset' }, DETECT_TIMEOUT).catch(() => undefined);
    else void this.detector.start(() => this.startDetector());
    if (!this.parakeet.usable) this.options.whisper.warm();
    void this.check();
    this.checkTimer = setInterval(() => void this.check(), CHECK_INTERVAL);
    this.checkTimer.unref();
  }

  /** The dictation ended. Models stay loaded a while, so the next one starts at once. */
  public stop(): void {
    this.listening = false;
    clearInterval(this.checkTimer);
    this.releaseLater();
  }

  public dispose(): void {
    this.disposed = true;
    this.listening = false;
    clearInterval(this.checkTimer);
    clearTimeout(this.idleTimer);
    this.release();
  }

  /** The model setting changed. */
  public changed(): void {
    this.parakeet.forgive();
    if (this.options.model() === 'small') this.parakeet.stop();
    else if (this.listening) void this.check();
  }

  /** Undefined while there is no speech detector, so dictation goes by loudness. */
  public get detect(): Detect | undefined {
    const detector = this.detector.usable;
    if (!detector) return undefined;
    return async samples => {
      try {
        return await detector.request<number[]>({ type: 'detect', samples }, DETECT_TIMEOUT);
      } catch (error) {
        if (this.detector.process === detector) this.detector.fail(error);
        throw error;
      }
    };
  }

  public async transcribe(samples: Int16Array, live: boolean): Promise<string> {
    const checked = !!this.detector.usable;
    const parakeet = this.parakeet.usable;
    if (parakeet && this.stalled !== parakeet) {
      const text = await this.tryParakeet(parakeet, samples, live);
      if (text !== undefined) return text;
    }
    return tidyWhisper(await this.options.whisper.transcribe(samples, live), checked);
  }

  /** Undefined when Whisper should take this phrase: Parakeet stalls, broke, or was ended to free video memory. */
  private async tryParakeet(parakeet: SpeechProcess, samples: Int16Array, live: boolean): Promise<string | undefined> {
    const answer = this.askParakeet(parakeet, samples, live).catch(error => {
      if (this.parakeet.process === parakeet) this.parakeet.fail(error);
      return undefined;
    });
    let timer: NodeJS.Timeout | undefined;
    let late = false;
    const patience = new Promise<undefined>(resolve => {
      timer = setTimeout(() => {
        late = true;
        resolve(undefined);
      }, live ? LIVE_PATIENCE : FINAL_PATIENCE);
    });
    const text = await Promise.race([answer, patience]);
    clearTimeout(timer);
    if (late) {
      this.stalled = parakeet;
      void answer.then(() => {
        if (this.stalled === parakeet) this.stalled = undefined;
      });
    }
    return text;
  }

  private async askParakeet(parakeet: SpeechProcess, samples: Int16Array, live: boolean): Promise<string> {
    const text = await parakeet.request<string>({ type: 'transcribe', samples }, PARAKEET_TIMEOUT);
    if (text.trim() || live || samples.length > RETRY_LONGEST) return text;
    const padded = new Int16Array(RETRY_SILENCE + samples.length);
    padded.set(samples, RETRY_SILENCE);
    return parakeet.request<string>({ type: 'transcribe', samples: padded }, PARAKEET_TIMEOUT);
  }

  private releaseLater(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.release(), IDLE_TIMEOUT);
    this.idleTimer.unref();
  }

  private release(): void {
    this.detector.stop();
    this.parakeet.stop();
  }

  private runtime(): Promise<SpeechRuntime> {
    const installed = installedSpeechRuntime(this.options.root);
    if (installed) return Promise.resolve(installed);
    this.installing ??= installSpeechRuntime(this.options.root).finally(() => { this.installing = undefined; });
    return this.installing;
  }

  private async startDetector(): Promise<void> {
    const { binding, detector } = await this.runtime();
    if (this.disposed) return;
    await this.detector.load(binding, detector, 'detector', DETECTOR_LOAD_TIMEOUT);
    if (!this.listening) this.releaseLater();
  }

  private async startParakeet(): Promise<void> {
    const { binding } = await this.runtime();
    const model = installedParakeet(this.options.root) ?? await this.options.installParakeet();
    // The download takes a while; the card may have filled up or the setting changed since.
    if (!await this.wantsParakeet() || this.disposed) return;
    await this.parakeet.load(binding, model, 'transcriber', PARAKEET_LOAD_TIMEOUT);
    if (this.parakeet.usable) this.options.log('Voice input uses Parakeet.');
    if (!this.listening) this.releaseLater();
  }

  private async wantsParakeet(): Promise<boolean> {
    const model = this.options.model();
    if (model !== 'auto') return model === 'parakeet';
    return hasRoomForParakeet(await videoMemory(() => this.listDevices()), !!this.parakeet.process);
  }

  private async listDevices(): Promise<SpeechDevice[]> {
    if (this.devices) return this.devices;
    const { binding } = await this.runtime();
    const process = new SpeechProcess(this.options.workerPath);
    try {
      return this.devices = await process.request<SpeechDevice[]>({ type: 'devices', binding }, DETECTOR_LOAD_TIMEOUT);
    } finally {
      process.dispose();
    }
  }

  private async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const wanted = await this.wantsParakeet();
      if (this.disposed) return;
      if (!wanted && this.parakeet.process) {
        this.parakeet.stop();
        this.options.log('Voice input uses Whisper: other programs need the video memory.');
        if (this.listening) this.options.whisper.warm();
      } else if (wanted && this.listening) {
        void this.parakeet.start(() => this.startParakeet());
      }
    } catch (error) {
      this.options.log(`Could not check video memory: ${describe(error)}`);
    } finally {
      this.checking = false;
    }
  }
}
