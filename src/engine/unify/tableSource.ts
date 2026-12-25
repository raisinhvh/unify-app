/** Reads and edits a game's own Luau or JSON data table without rewriting its formatting. */
import type { PageScalar, TableRow } from './interfacePage';
import { scanLuau, type LocatedRow } from './luauTable';
import { scanJson } from './jsonTable';

export interface CellWrite {
  row: string;
  /** Dotted field path. */
  field: string;
  value: PageScalar;
}

export type TableFileType = 'luau' | 'json';

function scan(source: string, type: TableFileType, path: string): LocatedRow[] {
  return type === 'luau' ? scanLuau(source, path) : scanJson(source, path);
}

/** Throws an Error with a readable message ("There is no table called Cards."). */
export function parseTable(source: string, type: TableFileType, path: string): TableRow[] {
  return scan(source, type, path).map(found => found.row);
}

function luauString(value: string, quote: string): string {
  let escaped = quote;
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (char === quote || char === '\\') escaped += `\\${char}`;
    else if (char === '\n') escaped += '\\n';
    else if (char === '\r') escaped += '\\r';
    else if (char === '\t') escaped += '\\t';
    else if (code < 32 || code === 127) escaped += `\\x${code.toString(16).padStart(2, '0')}`;
    else escaped += char;
  }
  return escaped + quote;
}

function literal(value: PageScalar, type: TableFileType, quote?: string): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('A number must be finite.');
    return String(value);
  }
  if (typeof value === 'string') return type === 'json' ? JSON.stringify(value) : luauString(value, quote ?? '"');
  if (typeof value === 'boolean') return String(value);
  throw new Error('Only numbers, text and booleans can be written.');
}

/** Replaces only the literal spans; verifies every row again after writing. */
export function patchTable(source: string, type: TableFileType, path: string, writes: readonly CellWrite[]): string {
  if (!writes.length) return source;
  const before = scan(source, type, path);
  const replacements: { start: number; end: number; text: string }[] = [];
  const changed = new Set<string>();
  for (const write of writes) {
    const matching = before.filter(found => found.row.key === write.row);
    if (matching.length !== 1) throw new Error(matching.length ? `Row ${write.row} appears twice.` : `Row ${write.row} was not found.`);
    const matches = matching[0].locations[write.field];
    if (!matches?.length) throw new Error(`Field ${write.field} was not found in ${write.row}.`);
    if (matches.length !== 1) throw new Error(`Field ${write.field} appears twice in ${write.row}.`);
    const found = matches[0];
    if (!found.cell.editable || found.start === undefined || found.end === undefined) throw new Error(`${write.field} is read-only.`);
    if (typeof write.value !== typeof found.cell.value || write.value === null) throw new Error(`${write.field} needs a ${typeof found.cell.value}.`);
    const identifier = `${write.row.length}:${write.row}${write.field}`;
    if (changed.has(identifier)) throw new Error(`${write.field} was written twice.`);
    changed.add(identifier);
    replacements.push({ start: found.start, end: found.end, text: literal(write.value, type, found.quote) });
  }
  replacements.sort((a, b) => b.start - a.start);
  let result = source;
  for (const replacement of replacements) result = result.slice(0, replacement.start) + replacement.text + result.slice(replacement.end);
  const after = scan(result, type, path);
  if (before.length !== after.length) throw new Error('The table changed while checking the edit.');
  for (let i = 0; i < before.length; i++) {
    const old = before[i].row;
    const next = after[i].row;
    if (old.key !== next.key || old.line !== next.line) throw new Error('A row changed while checking the edit.');
    const fields = Object.keys(old.cells);
    if (fields.length !== Object.keys(next.cells).length) throw new Error('A field changed while checking the edit.');
    for (const field of fields) {
      const previous = old.cells[field];
      const current = Object.hasOwn(next.cells, field) ? next.cells[field] : undefined;
      const write = writes.find(item => item.row === old.key && item.field === field);
      if (!current || current.value !== (write ? write.value : previous.value) || current.editable !== previous.editable || current.note !== previous.note || current.line !== previous.line || current.raw !== previous.raw) {
        throw new Error(`Could not check ${old.key}.${field} after writing.`);
      }
    }
  }
  return result;
}
