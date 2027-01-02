/**
 * Downloads the speech runtime (transcribe.cpp and its Node binding), the speech detector and Parakeet.
 *
 * They live next to Whisper's files instead of in the app, so the installer stays small and PCs that only use the
 * small model never fetch the large one.
 */
import { existsSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { run } from '../runtime/dependencies';
import { fetchPinned, type PinnedFile } from './pinnedDownload';

const RUNTIME_NAME = 'runtime-0.6.0';
/** npm packages by the folder they belong in. */
const PACKAGES: Record<string, PinnedFile> = {
  'transcribe-cpp': {
    url: 'https://registry.npmjs.org/transcribe-cpp/-/transcribe-cpp-0.6.0.tgz',
    sha256: '8f98b078bb878e515b75464549de61a2c2334956b7b66acf09c35282a22c4633',
    size: 63_766,
  },
  '@transcribe-cpp/win32-x64-cpu-vulkan': {
    url: 'https://registry.npmjs.org/@transcribe-cpp/win32-x64-cpu-vulkan/-/win32-x64-cpu-vulkan-0.6.0.tgz',
    sha256: 'bcd2bbfd93ea881e388c49965fc43f89d003d25d03bb1de6c1965e9d8119502c',
    size: 18_226_725,
  },
  koffi: {
    url: 'https://registry.npmjs.org/koffi/-/koffi-3.6.0.tgz',
    sha256: '8bbca0b9f536b1281ee74dc88a46d7b519b706a899b1aa67daa6838ab9f545c7',
    size: 326_180,
  },
  '@koromix/koffi-win32-x64': {
    url: 'https://registry.npmjs.org/@koromix/koffi-win32-x64/-/koffi-win32-x64-3.6.0.tgz',
    sha256: 'eac31de15d76930de79ae87af10d6a2edde67026c41012ac4125dbe068961763',
    size: 459_525,
  },
};
/** Silero VAD (MIT): says how likely each 32 ms of audio is speech. */
const DETECTOR: PinnedFile = {
  url: 'https://huggingface.co/handy-computer/silero-vad-v6.2-gguf/resolve/a9b2d61c20ae4ddf3644edb34969e8185a485448/silero-vad-v6.2-F32.gguf',
  sha256: '0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6',
  size: 1_241_056,
};
/** NVIDIA Parakeet TDT 0.6B v2, English (CC-BY-4.0). */
const PARAKEET: PinnedFile = {
  url: 'https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v2-gguf/resolve/58239cf6d0ecb0af921e7936c1e5e0a8dba91dbb/parakeet-tdt-0.6b-v2-Q5_K_M.gguf',
  sha256: 'dfa904520b95451599683613fea47766c378c5fdf5d8cddf48151226b6eaec85',
  size: 539_012_608,
};
export const PARAKEET_DOWNLOAD_BYTES = PARAKEET.size;

export interface SpeechRuntime {
  /** The binding's entry file, for the speech worker to import. */
  binding: string;
  /** The speech detector's model. */
  detector: string;
}

const runtimePath = (root: string) => join(root, RUNTIME_NAME);
const fileName = (file: PinnedFile) => file.url.slice(file.url.lastIndexOf('/') + 1);

function paths(root: string): SpeechRuntime {
  return {
    binding: join(runtimePath(root), 'node_modules', 'transcribe-cpp', 'dist', 'index.js'),
    detector: join(root, fileName(DETECTOR)),
  };
}

export function installedSpeechRuntime(root: string): SpeechRuntime | undefined {
  const target = paths(root);
  return existsSync(target.binding) && existsSync(target.detector) ? target : undefined;
}

async function installPackage(name: string, file: PinnedFile, staging: string): Promise<void> {
  const archive = join(staging, fileName(file));
  const folder = join(staging, 'node_modules', name);
  await fetchPinned(file, archive, () => undefined);
  await mkdir(folder, { recursive: true });
  // Windows ships tar; the full path avoids a different one on PATH that reads "C:" as a host name.
  const tar = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const unpacked = await run(tar, ['-xzf', archive, '-C', folder, '--strip-components=1'], 120_000);
  if (unpacked.code !== 0) throw new Error(`Could not unpack ${name}: ${unpacked.stderr.slice(-1000)}`);
  await rm(archive, { force: true });
}

export async function installSpeechRuntime(root: string): Promise<SpeechRuntime> {
  const target = paths(root);
  await mkdir(root, { recursive: true });
  if (!existsSync(target.binding)) {
    const staging = `${runtimePath(root)}.staging`;
    await rm(staging, { recursive: true, force: true });
    try {
      await mkdir(staging, { recursive: true });
      const installs = Object.entries(PACKAGES).map(([name, file]) => installPackage(name, file, staging));
      // All of them end before the folder is cleaned up, also when one fails.
      const failed = (await Promise.allSettled(installs)).find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
      await rm(runtimePath(root), { recursive: true, force: true });
      await rename(staging, runtimePath(root));
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  if (!existsSync(target.detector)) await fetchPinned(DETECTOR, target.detector, () => undefined);
  return target;
}

/** Path of the downloaded Parakeet model, or undefined when it still needs downloading. */
export function installedParakeet(root: string): string | undefined {
  const model = join(root, fileName(PARAKEET));
  return existsSync(model) ? model : undefined;
}

/** `onProgress` gets 0..1. */
export async function installParakeet(root: string, onProgress: (fraction: number) => void): Promise<string> {
  const model = join(root, fileName(PARAKEET));
  await mkdir(root, { recursive: true });
  let done = 0;
  await fetchPinned(PARAKEET, model, count => {
    done += count;
    onProgress(Math.min(1, done / PARAKEET.size));
  });
  return model;
}
