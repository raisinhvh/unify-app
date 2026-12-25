/** Persist successful interface workflow outputs separately from project definitions and other workflow runs. */
import { createHash } from 'node:crypto';
import { readFile, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Host } from '../extension';
import type { FilterValues } from '../unify/interfacePage';

export interface SavedSource {
  workflow: string;
  data: unknown;
  fetchedAt: number;
  filters: FilterValues;
}

function file(host: Host, project: string, interfaceId: string, sourceId: string): string {
  const hash = createHash('sha256').update(resolve(project)).digest('hex');
  // IDs are parsed from the definition, never taken from renderer messages.
  return join(host.context.globalStorageUri.fsPath, 'interface-data', hash, interfaceId, `${sourceId}.json`);
}

export async function loadSaved(host: Host, project: string, interfaceId: string, sourceId: string, workflow: string): Promise<SavedSource | undefined> {
  try {
    const result = JSON.parse(await readFile(file(host, project, interfaceId, sourceId), 'utf8')) as SavedSource;
    return result.workflow === workflow && typeof result.fetchedAt === 'number' ? result : undefined;
  } catch {
    return undefined;
  }
}

export async function saveSource(host: Host, project: string, interfaceId: string, sourceId: string, saved: SavedSource, stillCurrent: () => boolean): Promise<void> {
  const target = file(host, project, interfaceId, sourceId);
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(saved), 'utf8');
    if (!stillCurrent()) {
      await unlink(temporary);
      return;
    }
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}
