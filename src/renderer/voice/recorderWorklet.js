/**
 * Runs on the audio thread: hands the microphone to the page as 100 ms chunks of 16-bit samples.
 * Plain JS because the audio worklet loads it as its own file (see microphone.ts).
 */
const CHUNK_SAMPLES = 1600;

class UnifyRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Int16Array(CHUNK_SAMPLES);
    this.length = 0;
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    for (let index = 0; index < channel.length; index++) {
      const sample = Math.max(-1, Math.min(1, channel[index]));
      this.chunk[this.length++] = sample * 32767;
      if (this.length === CHUNK_SAMPLES) {
        this.port.postMessage(this.chunk);
        this.chunk = new Int16Array(CHUNK_SAMPLES);
        this.length = 0;
      }
    }
    return true;
  }
}

registerProcessor('unify-recorder', UnifyRecorder);
