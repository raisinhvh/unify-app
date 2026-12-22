/** Short synthesized beeps (WebAudio, no asset files), shared by the notification chime and dictation. */

let audioContext: AudioContext | undefined;

/** Created on first use, because browsers require a user gesture first. */
function context(): AudioContext {
  audioContext ??= new AudioContext();
  if (audioContext.state === 'suspended') void audioContext.resume();
  return audioContext;
}

/** One sine tone with a gentle attack and release so it stays soft. */
function tone(audio: AudioContext, startAt: number, frequency: number, duration: number): void {
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();

  oscillator.type = 'sine';
  oscillator.frequency.value = frequency;
  gain.gain.setValueAtTime(0, startAt);
  gain.gain.linearRampToValueAtTime(0.08, startAt + 0.02);
  gain.gain.linearRampToValueAtTime(0, startAt + duration);

  oscillator.connect(gain).connect(audio.destination);
  oscillator.start(startAt);
  oscillator.stop(startAt + duration);
}

/** Plays the tones one after another. Returns how many milliseconds until the speakers are quiet again. */
export function playTones(frequencies: number[], duration = 0.12): number {
  const audio = context();
  frequencies.forEach((frequency, index) => tone(audio, audio.currentTime + index * duration, frequency, duration));
  return (frequencies.length * duration + (audio.outputLatency || 0)) * 1000;
}
