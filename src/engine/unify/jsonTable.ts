/** Offset-preserving JSON table reader. JSON.parse validates the whole document before scanning. */
import type { PageScalar, TableCell, TableRow } from './interfacePage';
import { linesIn } from './luauLexer';
import type { LocatedCell, LocatedRow } from './luauTable';

interface JsonNode {
  kind: 'object' | 'array' | 'value';
  start: number;
  end: number;
  value?: PageScalar;
  fields?: { key: string; node: JsonNode }[];
  items?: JsonNode[];
}

export function scanJson(source: string, path: string): LocatedRow[] {
  const lineAt = linesIn(source);
  try { JSON.parse(source.replace(/^\ufeff/, '')); }
  catch { throw new Error('The JSON file has a syntax error.'); }
  let at = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const space = (): void => { while (/\s/.test(source[at] ?? '')) at++; };
  const string = (): string => {
    const start = at++;
    while (at < source.length) {
      if (source[at] === '\\') { at += 2; continue; }
      if (source[at++] === '"') break;
    }
    return JSON.parse(source.slice(start, at)) as string;
  };
  const parse = (depth: number): JsonNode => {
    if (depth > 128) throw new Error('The JSON table is nested too deeply.');
    space();
    const start = at;
    if (source[at] === '{') {
      const fields: { key: string; node: JsonNode }[] = [];
      at++; space();
      while (source[at] !== '}') {
        const key = string(); space(); at++; // colon
        fields.push({ key, node: parse(depth + 1) });
        space();
        if (source[at] === ',') { at++; space(); }
      }
      at++;
      return { kind: 'object', start, end: at, fields };
    }
    if (source[at] === '[') {
      const items: JsonNode[] = [];
      at++; space();
      while (source[at] !== ']') {
        items.push(parse(depth + 1)); space();
        if (source[at] === ',') { at++; space(); }
      }
      at++;
      return { kind: 'array', start, end: at, items };
    }
    if (source[at] === '"') {
      const value = string();
      return { kind: 'value', value, start, end: at };
    }
    while (at < source.length && !/[\s,}\]]/.test(source[at])) at++;
    return { kind: 'value', value: JSON.parse(source.slice(start, at)) as PageScalar, start, end: at };
  };
  let root = parse(0);
  for (const part of path.split('.').filter(Boolean)) {
    root = root.fields?.find(field => field.key === part)?.node as JsonNode;
    if (!root) throw new Error(`There is no table called ${path}.`);
  }
  if (root.kind !== 'object' && root.kind !== 'array') throw new Error(`There is no table called ${path || 'the root'}.`);
  const rows: LocatedRow[] = [];
  const entries = root.kind === 'array'
    ? root.items!.map((node, index) => ({ key: String(index + 1), node }))
    : root.fields!;
  for (const entry of entries) {
    if (entry.node.kind !== 'object') continue;
    const row: TableRow = { key: entry.key, line: lineAt(entry.node.start), cells: {} };
    const locations: Record<string, LocatedCell[]> = Object.create(null);
    const visit = (node: JsonNode, prefix: string, permitted: boolean, depth: number): void => {
      if (depth > 64) throw new Error('The table is nested too deeply.');
      if (node.kind === 'object') {
        for (const field of node.fields!) visit(field.node, prefix ? `${prefix}.${field.key}` : field.key, permitted && !field.key.includes('.'), depth + 1);
        return;
      }
      if (node.kind === 'array' && node.items!.some(item => item.kind === 'object')) {
        node.items!.forEach((item, index) => visit(item, `${prefix}.${index + 1}`, permitted, depth + 1));
        return;
      }
      const editable = permitted && node.kind === 'value' && node.value !== null;
      const cell: TableCell = { value: node.kind === 'value' ? node.value! : null, editable, line: lineAt(node.start) };
      if (!editable) cell.raw = source.slice(node.start, node.end);
      const found: LocatedCell = {
        cell,
        start: editable ? node.start : undefined,
        end: editable ? node.end : undefined,
        quote: typeof node.value === 'string' ? '"' : undefined,
      };
      Object.defineProperty(row.cells, prefix, { value: cell, writable: true, enumerable: true, configurable: true });
      (locations[prefix] ??= []).push(found);
    };
    visit(entry.node, '', true, 0);
    rows.push({ row, locations });
  }
  return rows;
}
