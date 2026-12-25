/** Read and safely patch project table files; resolve symlinks before accepting a path from a definition. */
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep, extname } from 'node:path';
import type { TableSource, TableRow, TableEdit, TableConflict } from '../unify/interfacePage';
import { parseTable, patchTable, type CellWrite, type TableFileType } from '../unify/tableSource';
import { atomicWrite } from './interfaces';

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

export async function tableFile(project: string, source: TableSource): Promise<{ file: string; type: TableFileType }> {
  if (!source.file || isAbsolute(source.file)) throw new Error('Table file must be inside the project.');
  const root = await realpath(project);
  const candidate = resolve(project, source.file);
  const lexical = relative(resolve(project), candidate);
  if (!lexical || lexical === '..' || lexical.startsWith(`..${sep}`) || isAbsolute(lexical)) {
    throw new Error('Table file must be inside the project.');
  }
  const file = await realpath(candidate);
  const rel = relative(root, file);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('Table file must be inside the project.');
  const ext = extname(file).toLowerCase();
  if (!['.json', '.luau', '.lua'].includes(ext)) throw new Error('Table file must be .json, .lua or .luau.');
  return { file, type: ext === '.json' ? 'json' : 'luau' };
}

export async function readTable(project: string, source: TableSource): Promise<TableRow[]> {
  const { file, type } = await tableFile(project, source);
  return parseTable(await readFile(file, 'utf8'), type, source.path);
}

/** Return conflicts for individual cells, preserving unrelated valid edits in one write. */
export async function applyTable(
  project: string,
  source: TableSource,
  edits: readonly TableEdit[],
): Promise<{ rows?: TableRow[]; applied: number; conflicts: TableConflict[]; error?: string }> {
  if (!Array.isArray(edits) || edits.length > 1000) return { applied: 0, conflicts: [], error: 'Too many table edits.' };
  try {
    const { file, type } = await tableFile(project, source);
    for (let attempt = 0; attempt < 3; attempt++) {
      const original = await readFile(file, 'utf8');
      const rows = parseTable(original, type, source.path);
      const conflicts: TableConflict[] = [];
      const writes: CellWrite[] = [];
      const seen = new Set<string>();
      for (const edit of edits) {
        if (!edit || typeof edit.row !== 'string' || typeof edit.field !== 'string') continue;
        const identity = JSON.stringify([edit.row, edit.field]);
        if (seen.has(identity)) continue;
        seen.add(identity);
        const cell = rows.find(row => row.key === edit.row)?.cells[edit.field];
        const column = source.columns?.find((item): item is Extract<typeof item, { field: string }> =>
          'field' in item && item.field === edit.field);
        const reason = !cell ? 'missing' : !cell.editable || (source.columns && (!column || column.readOnly)) ? 'readonly'
          : cell.value !== edit.from ? 'changed' : undefined;
        if (reason) conflicts.push({ ...edit, current: cell?.value ?? null, reason });
        else writes.push({ row: edit.row, field: edit.field, value: edit.to });
      }
      if (writes.length) {
        const updated = patchTable(original, type, source.path, writes);
        // Detect an edit or atomic rename between our read and write; retry against fresh content.
        if (await readFile(file, 'utf8') !== original || (await realpath(resolve(project, source.file))) !== file) continue;
        await atomicWrite(file, updated);
        return { applied: writes.length, conflicts, rows: parseTable(updated, type, source.path) };
      }
      return { applied: 0, conflicts, rows };
    }
    return { applied: 0, conflicts: [], error: 'Table file kept changing. Try again.' };
  } catch (error) {
    return { applied: 0, conflicts: [], error: errorText(error) };
  }
}
