/** Public video tools. Files are kept in each creative; processes belong to this instance. */
import { join } from 'node:path';
import type { VideoTools } from './ports';
import { VideoPrograms } from './ffmpeg';
import { importFrames, importMedia, lookAt, readInfo } from './videoImport';
import { DrawPool, drawStills, writeVideo } from './videoExport';

export function createVideoTools(options: { dataFolder: string; log: (line: string) => void; workerPath?: string }): VideoTools {
  const programs = new VideoPrograms(options.dataFolder, options.log);
  const workerPath = options.workerPath ?? join(__dirname, 'creatives-frame-worker.js');
  const active = new Set<DrawPool>();
  return {
    find: () => programs.find(),
    install: () => programs.install(),
    importMedia: (source, folder, work) => importMedia(programs, source, folder, work),
    importFrames: (frames, fps, folder, work) => importFrames(programs, frames, fps, folder, work),
    info: readInfo,
    look: (source, work) => lookAt(programs, source, work),
    stills: (job, frames, longSide, signal) => drawStills(programs, workerPath, job, frames, longSide, signal, active),
    export: (job, target, work) => writeVideo(programs, workerPath, job, target, work, active),
    dispose: () => {
      programs.dispose();
      for (const pool of active) void pool.close();
      active.clear();
    },
  };
}
