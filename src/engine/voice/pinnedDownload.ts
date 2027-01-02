import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** A download whose contents are fixed, so a new upstream build can't change what runs on the user's machine. */
export interface PinnedFile {
  url: string;
  sha256: string;
  size: number;
}

const STALL_TIMEOUT = 60_000;

/** Downloads one pinned file, checking its hash; `onBytes` gets each chunk's length. */
export async function fetchPinned(file: PinnedFile, destination: string, onBytes: (count: number) => void): Promise<void> {
  const controller = new AbortController();
  let stall = setTimeout(() => controller.abort(), STALL_TIMEOUT);
  const partial = `${destination}.part`;
  try {
    const response = await fetch(file.url, { signal: controller.signal, redirect: 'follow' });
    if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}): ${file.url}`);
    const hash = createHash('sha256');
    let total = 0;
    const check = async function* (chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
      for await (const chunk of chunks) {
        clearTimeout(stall);
        stall = setTimeout(() => controller.abort(), STALL_TIMEOUT);
        total += chunk.length;
        if (total > file.size) throw new Error(`Download is larger than expected: ${file.url}`);
        hash.update(chunk);
        onBytes(chunk.length);
        yield chunk;
      }
    };
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), check, createWriteStream(partial));
    if (hash.digest('hex') !== file.sha256) throw new Error(`Downloaded file failed its SHA-256 check: ${file.url}`);
    await rename(partial, destination);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    if (controller.signal.aborted) throw new Error(`Download stalled: ${file.url}`);
    throw error;
  } finally {
    clearTimeout(stall);
  }
}
