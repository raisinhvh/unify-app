import { Segmenter } from './segmenter';

/** What a spoken keyword does to the text box. */
export type VoiceAction = 'deleteWord' | 'deletePhrase' | 'newLine' | 'clear' | 'send' | 'stop';
export interface VoiceCommand { phrase: string; action: VoiceAction }
/** A dictated result, split into text to insert and keywords to run, in spoken order. */
export type VoicePart = { text: string } | { action: VoiceAction };

export const VOICE_ACTIONS: readonly VoiceAction[] = ['deleteWord', 'deletePhrase', 'newLine', 'clear', 'send', 'stop'];
export const defaultVoiceCommands = (): VoiceCommand[] => [
  { phrase: 'delete word', action: 'deleteWord' },
  { phrase: 'scratch that', action: 'deletePhrase' },
  { phrase: 'new line', action: 'newLine' },
  { phrase: 'clear message', action: 'clear' },
  { phrase: 'send message', action: 'send' },
  { phrase: 'stop listening', action: 'stop' },
];
const MAX_COMMANDS = 30;

/** Accepts any stored value; keeps known actions and the first entry for each phrase. */
export function normalizeVoiceCommands(value: unknown): VoiceCommand[] {
  if (!Array.isArray(value)) return defaultVoiceCommands();
  const seen = new Set<string>();
  const result: VoiceCommand[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const { phrase, action } = item as Record<string, unknown>;
    const text = typeof phrase === 'string' ? phrase.trim().replace(/\s+/g, ' ').slice(0, 60) : '';
    if (!text || seen.has(text.toLowerCase()) || !VOICE_ACTIONS.includes(action as VoiceAction)) continue;
    seen.add(text.toLowerCase());
    result.push({ phrase: text, action: action as VoiceAction });
    if (result.length >= MAX_COMMANDS) break;
  }
  return result;
}

/** Splits dictated text on keyword phrases, so "fix it new line thanks" becomes text, newLine, text. */
export function splitVoiceCommands(text: string, commands: VoiceCommand[]): VoicePart[] {
  const phrases = commands.map(command => command.phrase).sort((a, b) => b.length - a.length);
  if (!phrases.length) return text.trim() ? [{ text: text.trim() }] : [];
  const pattern = phrases.map(phrase => phrase.split(' ').map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')).join('|');
  const matcher = new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])[.,!?]?`, 'giu');
  const parts: VoicePart[] = [];
  let last = 0;
  for (const match of text.matchAll(matcher)) {
    const before = text.slice(last, match.index).trim();
    if (before) parts.push({ text: before });
    const spoken = match[0].replace(/[.,!?]$/, '').replace(/\s+/g, ' ').toLowerCase();
    const command = commands.find(item => item.phrase.toLowerCase() === spoken);
    if (command) parts.push({ action: command.action });
    last = match.index + match[0].length;
  }
  const rest = text.slice(last).trim();
  if (rest) parts.push({ text: rest });
  return parts;
}

/** Whisper's transcript without sound tags like [BLANK_AUDIO] or (wind blowing). */
export function cleanTranscript(output: string): string {
  return output
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** What to type for a phrase that is still being spoken. Commands other than a new line wait for the phrase to end. */
export function liveText(transcript: string, commands: VoiceCommand[]): string {
  // Whisper closes every clip with a full stop, which would flicker after each word.
  const settled = cleanTranscript(transcript).replace(/[\s.\u2026]+$/, '');
  let text = '';
  for (const part of splitVoiceCommands(settled, commands)) {
    if ('text' in part) text += text && !text.endsWith('\n') ? ` ${part.text}` : part.text;
    else if (part.action === 'newLine') text += '\n';
  }
  return text;
}

export interface DictationEvents {
  /** The phrase so far, while it is being spoken. Replaces the previous text of the same utterance. */
  onText(target: number, utterance: number, text: string): void;
  /** The finished phrase, in spoken order. Empty `parts` means nothing was said, so its live text goes away. */
  onResult(target: number, utterance: number, parts: VoicePart[]): void;
  /** Called once when dictation ends; `error` is set when something could not be transcribed. */
  onStopped(error?: string): void;
}

export type Transcribe = (samples: Int16Array, live: boolean) => Promise<string>;

interface Utterance {
  id: number;
  target: number;
}

const LIVE_INTERVAL = 250;
const LIVE_MINIMUM_VOICED = 8; // 50 ms frames
const STOP_TIMEOUT = 60_000;

/**
 * One dictation session: takes microphone audio, cuts it into phrases and transcribes them one at a time. While a
 * phrase is still being spoken it is transcribed again and again, so the words show up as they are said.
 *
 * `target` says which text box a phrase belongs to; each phrase keeps the target it started with.
 */
export class Dictation {
  private readonly segmenter: Segmenter;
  private readonly finals: (Utterance & { samples: Int16Array })[] = [];
  private current?: Utterance;
  private target = 0;
  private utterances = 0;
  private transcribing = false;
  private livedAt = 0;
  private livedVoiced = 0;
  private stopping = false;
  private finished = false;
  private failure?: string;
  private stopTimer?: NodeJS.Timeout;

  public constructor(
    private readonly commands: VoiceCommand[],
    private readonly transcribe: Transcribe,
    private readonly events: DictationEvents,
  ) {
    this.segmenter = new Segmenter({
      onStart: () => {
        this.current = { id: ++this.utterances, target: this.target };
        this.livedVoiced = 0;
      },
      onEnd: samples => {
        if (this.current) this.finals.push({ ...this.current, samples });
        this.current = undefined;
      },
      onDiscard: () => {
        if (this.current) this.events.onResult(this.current.target, this.current.id, []);
        this.current = undefined;
      },
    });
  }

  public push(samples: Int16Array): void {
    if (this.stopping || this.finished) return;
    this.segmenter.push(samples);
    this.pump();
  }

  /** Ends the phrase in progress; everything said from now on belongs to `target`. */
  public cut(target: number): void {
    if (this.stopping || this.finished) return;
    this.segmenter.flush();
    this.target = target;
    this.pump();
  }

  /** The first call finishes the phrases already spoken before ending; a second call ends at once. */
  public stop(): void {
    if (this.finished) return;
    if (this.stopping) {
      this.finish();
      return;
    }
    this.stopping = true;
    this.segmenter.flush();
    this.stopTimer = setTimeout(() => this.finish('Transcribing took too long.'), STOP_TIMEOUT);
    this.pump();
  }

  /** Finished phrases go first. The phrase being spoken is only transcribed while nothing else waits. */
  private pump(): void {
    if (this.finished || this.transcribing) return;
    const final = this.finals.shift();
    if (final) {
      void this.transcribeFinal(final);
      return;
    }
    if (this.stopping) {
      this.finish(this.failure);
      return;
    }
    const voiced = this.segmenter.voicedFrames;
    if (!this.current || voiced < LIVE_MINIMUM_VOICED || voiced === this.livedVoiced) return;
    if (Date.now() - this.livedAt < LIVE_INTERVAL) return;
    this.livedVoiced = voiced;
    void this.transcribeLive(this.current);
  }

  private async transcribeFinal(phrase: Utterance & { samples: Int16Array }): Promise<void> {
    this.transcribing = true;
    let parts: VoicePart[] | undefined;
    try {
      parts = splitVoiceCommands(cleanTranscript(await this.transcribe(phrase.samples, false)), this.commands);
    } catch (error) {
      // One failed phrase must not drop the ones after it. The error is reported when dictation ends.
      this.failure = `Whisper could not transcribe: ${(error as Error).message.split('\n')[0]}`;
    }
    this.transcribing = false;
    if (this.finished) return;
    if (parts) this.events.onResult(phrase.target, phrase.id, parts);
    this.pump();
  }

  private async transcribeLive(utterance: Utterance): Promise<void> {
    this.transcribing = true;
    let text = '';
    try {
      text = liveText(await this.transcribe(this.segmenter.samples(), true), this.commands);
    } catch {
      // The finished phrase is transcribed again anyway, and reports the error if it keeps failing.
    }
    this.transcribing = false;
    this.livedAt = Date.now();
    if (this.finished) return;
    if (text) this.events.onText(utterance.target, utterance.id, text);
    this.pump();
  }

  private finish(error?: string): void {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.stopTimer);
    this.events.onStopped(error);
  }
}
