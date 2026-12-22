/** The default microphone as 16 kHz mono 16-bit chunks, about ten a second. */
import workletUrl from './recorderWorklet.js?url&no-inline';

const sampleRate = 16_000;

export interface Microphone {
  close(): void;
}

function friendlyError(error: unknown): Error {
  const name = error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError') return new Error('Microphone access is blocked. Allow desktop apps to use it in Windows privacy settings.');
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return new Error('No microphone was found.');
  if (name === 'NotReadableError') return new Error('The microphone could not be opened. Another app may be using it.');
  return new Error(`The microphone could not be opened: ${error instanceof Error ? error.message : String(error)}`);
}

/** `onChunk` gets the samples and their loudness (0..1). `onLost` runs when the device goes away. */
export async function openMicrophone(onChunk: (samples: Int16Array, level: number) => void, onLost: () => void): Promise<Microphone> {
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  const close = () => {
    stream?.getTracks().forEach(track => track.stop());
    if (context && context.state !== 'closed') void context.close();
  };
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true },
    });
    context = new AudioContext({ sampleRate });
    await context.audioWorklet.addModule(workletUrl);
    const recorder = new AudioWorkletNode(context, 'unify-recorder', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
    recorder.port.onmessage = (event: MessageEvent<Int16Array>) => {
      let sum = 0;
      for (const sample of event.data) sum += sample * sample;
      onChunk(event.data, Math.sqrt(sum / event.data.length) / 32768);
    };
    context.createMediaStreamSource(stream).connect(recorder);
    stream.getAudioTracks()[0]?.addEventListener('ended', onLost);
    if (context.state === 'suspended') await context.resume();
  } catch (error) {
    close();
    throw friendlyError(error);
  }
  return { close };
}

/** Base64 of the samples as little-endian bytes, which every platform Unify runs on uses natively. */
export function encodeSamples(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
