/**
 * Cuts a stream of 16 kHz mono samples into phrases on pauses. Pure: no audio device, no timers.
 *
 * A frame counts as speech by the speech detector's answer, or by loudness when there is no detector.
 *
 * Tuning notes: a 1 s pause ends a phrase (800 ms split sentences mid-thought), a 600 ms preroll keeps soft word
 * onsets, and a short start keeps answers like "yes" and "no".
 */
export const SAMPLE_RATE = 16_000;
/** Samples the speech detector judges at once (32 ms). */
export const DETECTOR_FRAME = 512;
const LOUDNESS_FRAME = 800; // 50 ms
/** Speech in a row that starts a phrase. Loudness needs more, since clicks are loud too. */
const START_LOUD = LOUDNESS_FRAME * 3;
const START_DETECTED = DETECTOR_FRAME * 3;
const END_QUIET = SAMPLE_RATE;
const PREROLL = SAMPLE_RATE * 0.6;
/** Pause kept after the last word. Parakeet often answers nothing when a one-word phrase ends in a longer one. */
const TAIL = SAMPLE_RATE * 0.2;
const MAXIMUM_SAMPLES = SAMPLE_RATE * 28; // Whisper reads at most 30 s at once
/** Words trail off, so staying in a phrase takes less certainty than starting one. */
const START_PROBABILITY = 0.5;
const STAY_PROBABILITY = 0.35;

export interface SegmenterEvents {
  onStart(): void;
  /** The phrase ended; `samples` is the whole phrase including its preroll. */
  onEnd(samples: Int16Array): void;
}

function loudness(frame: Int16Array): number {
  let sum = 0;
  for (const sample of frame) sum += sample * sample;
  return Math.sqrt(sum / frame.length);
}

export class Segmenter {
  private readonly partial = new Int16Array(LOUDNESS_FRAME);
  private partialLength = 0;
  private preroll: Int16Array[] = [];
  private prerollLength = 0;
  private phrase?: Int16Array[];
  private phraseLength = 0;
  private floor = 150;
  private starting = 0;
  private quiet = 0;
  private voiced = 0;
  /** The detector judged the phrase. Loudness misses soft word endings, so its pauses are not trimmed. */
  private detected = false;

  public constructor(private readonly events: SegmenterEvents) {}

  public get active(): boolean {
    return !!this.phrase;
  }

  /** Samples of speech in the phrase so far. */
  public get voicedSamples(): number {
    return this.voiced;
  }

  /** Takes a chunk of any length and judges it by loudness. */
  public push(samples: Int16Array): void {
    let offset = 0;
    while (offset < samples.length) {
      const count = Math.min(LOUDNESS_FRAME - this.partialLength, samples.length - offset);
      this.partial.set(samples.subarray(offset, offset + count), this.partialLength);
      this.partialLength += count;
      offset += count;
      if (this.partialLength === LOUDNESS_FRAME) {
        this.partialLength = 0;
        this.judgeLoudness(this.partial.slice());
      }
    }
  }

  /** Takes one frame the speech detector judged: how likely it is speech, 0 to 1. */
  public pushDetected(frame: Int16Array, probability: number): void {
    this.detected = true;
    this.add(frame, probability >= (this.phrase ? STAY_PROBABILITY : START_PROBABILITY), START_DETECTED);
  }

  /** Everything heard of the phrase in progress, without most of the pause at its end. */
  public samples(): Int16Array {
    const joined = new Int16Array(this.phraseLength);
    let offset = 0;
    for (const frame of this.phrase || []) {
      joined.set(frame, offset);
      offset += frame.length;
    }
    const pause = this.detected ? Math.max(0, this.quiet - TAIL) : 0;
    return joined.subarray(0, joined.length - pause);
  }

  /** Ends the phrase in progress now and forgets buffered audio, so nothing said before leaks into the next one. */
  public flush(): void {
    this.finish();
    this.preroll = [];
    this.prerollLength = 0;
    this.partialLength = 0;
  }

  private judgeLoudness(frame: Int16Array): void {
    this.detected = false;
    const level = loudness(frame);
    if (this.phrase) {
      this.add(frame, level > Math.max(this.floor * 2, 90), START_LOUD);
      return;
    }
    const speech = level > Math.max(this.floor * 3, 140);
    this.floor = speech ? this.floor * 0.995 + level * 0.005 : Math.max(30, this.floor * 0.95 + level * 0.05);
    this.add(frame, speech, START_LOUD);
  }

  /** `needed`: samples of speech in a row that start a phrase. */
  private add(frame: Int16Array, speech: boolean, needed: number): void {
    if (this.phrase) {
      this.phrase.push(frame);
      this.phraseLength += frame.length;
      if (speech) this.voiced += frame.length;
      this.quiet = speech ? 0 : this.quiet + frame.length;
      if (this.quiet >= END_QUIET || this.phraseLength >= MAXIMUM_SAMPLES) this.finish();
      return;
    }
    this.preroll.push(frame);
    this.prerollLength += frame.length;
    while (this.prerollLength > PREROLL) this.prerollLength -= this.preroll.shift()!.length;
    this.starting = speech ? this.starting + frame.length : 0;
    if (this.starting < needed) return;
    this.phrase = this.preroll;
    this.phraseLength = this.prerollLength;
    this.preroll = [];
    this.prerollLength = 0;
    this.voiced = this.starting;
    this.quiet = 0;
    this.events.onStart();
  }

  private finish(): void {
    if (this.phrase) {
      const samples = this.samples();
      this.phrase = undefined;
      this.phraseLength = 0;
      this.events.onEnd(samples);
    }
    this.starting = 0;
    this.quiet = 0;
    this.voiced = 0;
  }
}
