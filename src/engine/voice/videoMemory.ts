/** How much video memory is free, counting what every program uses. */
import { run } from '../runtime/dependencies';
import type { SpeechDevice } from './speechProcess';

/** Megabytes. */
export interface VideoMemory {
  total: number;
  free: number;
}

const MEGABYTE = 2 ** 20;
/** Parakeet takes about 600 MB. It starts only with plenty to spare, and leaves again when the PC runs short. */
const FREE_TO_START = 2_500;
const FREE_TO_STAY = 1_000;

export function hasRoomForParakeet(memory: VideoMemory | undefined, loaded: boolean): boolean {
  return !!memory && memory.free >= (loaded ? FREE_TO_STAY : FREE_TO_START);
}

/** Reads nvidia-smi's "total, free" lines; with several cards the largest counts. */
export function parseNvidiaMemory(output: string): VideoMemory | undefined {
  return output.split('\n')
    .map(line => line.split(',').map(part => Number.parseInt(part, 10)))
    .filter(([total, free]) => total > 0 && free >= 0)
    .map(([total, free]) => ({ total, free }))
    .sort((a, b) => b.total - a.total)[0];
}

async function nvidiaMemory(): Promise<VideoMemory | undefined> {
  try {
    const { code, stdout } = await run('nvidia-smi.exe', ['--query-gpu=memory.total,memory.free', '--format=csv,noheader,nounits'], 10_000);
    return code === 0 ? parseNvidiaMemory(stdout) : undefined;
  } catch {
    return undefined; // no NVIDIA driver
  }
}

/** Bytes in use on the busiest card. This class, unlike Get-Counter, has the same name in every Windows language. */
const USAGE_SCRIPT = '(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory -ErrorAction Stop | Measure-Object DedicatedUsage -Maximum).Maximum';

export async function otherVideoMemory(devices: SpeechDevice[]): Promise<VideoMemory | undefined> {
  const largest = Math.max(0, ...devices.filter(device => device.deviceType === 'gpu').map(device => device.memoryTotal));
  if (!largest) return undefined;
  try {
    const { code, stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', USAGE_SCRIPT], 30_000);
    const used = Number.parseInt(stdout, 10);
    if (code !== 0 || !Number.isFinite(used)) return undefined;
    return { total: largest / MEGABYTE, free: Math.max(0, largest - used) / MEGABYTE };
  } catch {
    return undefined;
  }
}

/** Undefined without a separate graphics card, or when its memory can't be read. `devices` is only asked without NVIDIA. */
export async function videoMemory(devices: () => Promise<SpeechDevice[]>): Promise<VideoMemory | undefined> {
  return await nvidiaMemory() ?? await otherVideoMemory(await devices());
}
