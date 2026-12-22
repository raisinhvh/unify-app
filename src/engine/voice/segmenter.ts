/**
 * Cuts a stream of 16 kHz mono samples into phrases on pauses. Pure: no audio device, no timers.
 *
 * Tuning notes: a 1 s pause ends a phrase (800 ms split sentences mid-thought), a 600 ms preroll keeps soft word
 * onsets, and a 150 ms voiced minimum keeps short answers like "yes" and "no".
 */
export const SAMPLE_RATE = 16_000;
const FRAME_SAMPLES = 800; // 50 ms
const START_FRAMES = 3;
const END_FRAMES = 20;
const PREROLL_FRAMES = 12;
const MINIMUM_VOICED_FRAMES = 3;
const MAXIMUM_SAMPLES = SAMPLE_RATE * 28; // Whisper reads at most 30 s at once

export interface SegmenterEvents {
  onStart(): void;
  /** The phrase ended; `samples` is the whole phrase including its preroll. */
  onEnd(samples: Int16Array): void;
  /** The phrase was too short to be speech (a click or a cough). */
  onDiscard(): void;
}

function loudness(frame: Int16Array): number {
  let sum = 0;
  for (const sample of frame) sum += sample * sample;
  return Math.sqrt(sum / frame.length);
}

export class Segmenter {
  private readonly partial = new Int16Array(FRAME_SAMPLES);
  private partialLength = 0;
  private preroll: Int16Array[] = [];
  private phrase?: Int16Array[];
  private floor = 150;
  private loudFrames = 0;
  private quietFrames = 0;
  private voiced = 0;

  public constructor(private readonly events: SegmenterEvents) {}

  public get active(): boolean {
    return !!this.phrase;
  }

  /** Loud frames (50 ms each) in the phrase so far. */
  public get voicedFrames(): number {
    return this.voiced;
  }

  /** Takes a chunk of any length. */
  public push(samples: Int16Array): void {
    let offset = 0;
    while (offset < samples.length) {
      const count = Math.min(FRAME_SAMPLES - this.partialLength, samples.length - offset);
      this.partial.set(samples.subarray(offset, offset + count), this.partialLength);
      this.partialLength += count;
      offset += count;
      if (this.partialLength === FRAME_SAMPLES) {
        this.partialLength = 0;
        this.frame(this.partial.slice());
      }
    }
  }

  /** Everything heard of the phrase in progress. */
  public samples(): Int16Array {
    const frames = this.phrase || [];
    const joined = new Int16Array(frames.length * FRAME_SAMPLES);
    frames.forEach((frame, index) => joined.set(frame, index * FRAME_SAMPLES));
    return joined;
  }

  /** Ends the phrase in progress now and forgets buffered audio, so nothing said before leaks into the next one. */
  public flush(): void {
    this.finish();
    this.preroll = [];
    this.partialLength = 0;
  }

  private frame(frame: Int16Array): void {
    const level = loudness(frame);
    if (!this.phrase) {
      this.preroll.push(frame);
      if (this.preroll.length > PREROLL_FRAMES) this.preroll.shift();
      if (level > Math.max(this.floor * 3, 140)) {
        this.loudFrames++;
        this.floor = this.floor * 0.995 + level * 0.005;
      } else {
        this.loudFrames = 0;
        this.floor = Math.max(30, this.floor * 0.95 + level * 0.05);
      }
      if (this.loudFrames >= START_FRAMES) {
        this.phrase = this.preroll;
        this.preroll = [];
        this.voiced = this.loudFrames;
        this.quietFrames = 0;
        this.events.onStart();
      }
      return;
    }
    this.phrase.push(frame);
    if (level > Math.max(this.floor * 2, 90)) {
      this.voiced++;
      this.quietFrames = 0;
    } else {
      this.quietFrames++;
    }
    if (this.quietFrames >= END_FRAMES || this.phrase.length * FRAME_SAMPLES >= MAXIMUM_SAMPLES) this.finish();
  }

  private finish(): void {
    if (this.phrase) {
      const samples = this.samples();
      const heard = this.voiced >= MINIMUM_VOICED_FRAMES;
      this.phrase = undefined;
      if (heard) this.events.onEnd(samples);
      else this.events.onDiscard();
    }
    this.loudFrames = 0;
    this.quietFrames = 0;
    this.voiced = 0;
  }
}
