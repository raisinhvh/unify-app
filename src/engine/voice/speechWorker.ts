/**
 * Runs one speech model in a process of its own, so a crash in a graphics driver can't take Unify down and ending the
 * process gives back all of its video memory.
 */
import { pathToFileURL } from 'node:url';
import type { SpeechDevice, SpeechJob, SpeechReply, SpeechRequest } from './speechProcess';

// The parts of transcribe.cpp's binding used here; it is downloaded, so its own types are not available.
interface VadSession {
  streamFeed(samples: Float32Array): Promise<{ probs: number[] }>;
  streamReset(): void;
}
interface Model {
  createVadSession(): VadSession;
  transcribe(samples: Float32Array): Promise<{ text: string }>;
}
interface Binding {
  getAvailableBackendsAsync(): Promise<SpeechDevice[]>;
  TranscribeModel: { load(path: string, options: { device?: SpeechDevice }): Promise<Model> };
}

const SAMPLE_RATE = 16_000;
/** The graphics driver compiles its programs per clip length, slowly the first time; these cover short to longest. */
const WARM_SECONDS = [1, 1.3, 3.7, 9.1, 22, 28];

let binding: Binding | undefined;
let model: Model | undefined;
let detector: VadSession | undefined;

function floats(samples: Int16Array): Float32Array {
  const result = new Float32Array(samples.length);
  for (let index = 0; index < samples.length; index++) result[index] = samples[index] / 32_768;
  return result;
}

async function importBinding(path: string): Promise<Binding> {
  return binding ??= await import(pathToFileURL(path).href) as Binding;
}

async function perform(job: SpeechJob): Promise<unknown> {
  switch (job.type) {
    case 'devices': {
      const devices = await (await importBinding(job.binding)).getAvailableBackendsAsync();
      return devices.map(({ deviceType, memoryTotal }) => ({ deviceType, memoryTotal }));
    }
    case 'load': {
      const { getAvailableBackendsAsync, TranscribeModel } = await importBinding(job.binding);
      const devices = [...await getAvailableBackendsAsync()].sort((a, b) => b.memoryTotal - a.memoryTotal);
      const wanted = job.role === 'detector' ? ['cpu'] : ['gpu', 'igpu', 'cpu'];
      const device = wanted.map(type => devices.find(item => item.deviceType === type)).find(Boolean);
      model = await TranscribeModel.load(job.model, { device });
      if (job.role === 'detector') {
        detector = model.createVadSession();
      } else {
        const lengths = device?.deviceType === 'cpu' ? [1] : WARM_SECONDS;
        for (const seconds of lengths) await model.transcribe(new Float32Array(Math.round(seconds * SAMPLE_RATE)));
      }
      return undefined;
    }
    case 'reset':
      detector?.streamReset();
      return undefined;
    case 'detect':
      if (!detector) throw new Error('No speech detector is loaded.');
      return (await detector.streamFeed(floats(job.samples))).probs;
    case 'transcribe':
      if (!model) throw new Error('No speech model is loaded.');
      return (await model.transcribe(floats(job.samples))).text;
  }
}

let queue = Promise.resolve();
process.on('message', ({ id, job }: SpeechRequest) => {
  queue = queue.then(async () => {
    let reply: SpeechReply;
    try {
      reply = { id, value: await perform(job) };
    } catch (error) {
      reply = { id, error: error instanceof Error ? error.message : String(error) };
    }
    process.send?.(reply);
  });
});
process.on('disconnect', () => process.exit(0));
