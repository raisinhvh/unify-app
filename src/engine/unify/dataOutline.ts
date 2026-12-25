/**
 * A short text that shows what a page's data looks like, for agents writing expressions (`read_interfaces`): the real
 * field names with example values instead of megabytes of data. Pure.
 *
 *   outlineData({ metrics: [{ metric: 'DailyActiveUsers', daily: [['2026-12-01', 5200]] }] })
 *   // { metrics: list of 1: { metric: "DailyActiveUsers", daily: list of 1: ["2026-12-01", 5200] } }
 */
import type { TableRow } from './interfacePage';

const MAX_DEPTH = 6;
const MAX_KEYS = 40;
const MAX_TEXT = 40;
const MAX_CHOICES = 12;
/** List items looked at to find every field and its different texts. */
const MAX_ITEMS = 50;
const MAX_LENGTH = 4000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function example(value: unknown): string {
  if (typeof value !== 'string') {
    return String(value ?? null);
  }
  return JSON.stringify(value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}…` : value);
}

function limited(parts: string[], limit: number): string {
  const more = parts.length - limit;
  return [...parts.slice(0, limit), ...(more > 0 ? [`${more} more`] : [])].join(', ');
}

/** One field as it appears across several rows: its different texts, or the outline of the first value there is. */
function describeField(values: unknown[], depth: number): string {
  const texts = [...new Set(values)].filter((value): value is string => typeof value === 'string');
  if (texts.length > 1 && texts.length <= MAX_CHOICES) {
    return texts.map(example).join(' | ');
  }
  return describe(values.find(value => value !== undefined && value !== null), depth);
}

function describeRecords(records: Record<string, unknown>[], depth: number): string {
  const keys = [...new Set(records.flatMap(record => Object.keys(record)))];
  const fields = keys.map(key => {
    const values = records.map(record => (Object.hasOwn(record, key) ? record[key] : undefined));
    return `${key}: ${describeField(values, depth + 1)}`;
  });
  return `{ ${limited(fields, MAX_KEYS)} }`;
}

function describe(value: unknown, depth: number): string {
  if (Array.isArray(value)) {
    if (!value.length) {
      return 'empty list';
    }
    const items = value.slice(0, MAX_ITEMS);
    if (depth >= MAX_DEPTH) {
      return `list of ${value.length}`;
    }
    if (items.every(isRecord)) {
      return `list of ${value.length}: ${describeRecords(items, depth)}`;
    }
    if (items.some(item => typeof item === 'object' && item !== null)) {
      return `list of ${value.length}: ${describe(items[0], depth + 1)}`;
    }
    return `[${limited(items.map(example), 3)}]`;
  }
  if (isRecord(value)) {
    return depth >= MAX_DEPTH ? 'object' : describeRecords([value], depth);
  }
  return example(value);
}

function cut(text: string): string {
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}…` : text;
}

/** For a workflow's outputs. */
export function outlineData(value: unknown): string {
  return cut(describe(value, 0));
}

/** For a table: its row keys and every field with an example, marked when it cannot be edited. */
export function outlineRows(rows: readonly TableRow[]): string {
  const fields = new Map<string, string>();
  for (const row of rows) {
    for (const [field, cell] of Object.entries(row.cells)) {
      if (!fields.has(field)) {
        const shown = cell.value === null && cell.raw ? example(cell.raw) : example(cell.value);
        fields.set(field, `${field}: ${shown}${cell.editable ? '' : ' (read-only)'}`);
      }
    }
  }
  const keys = limited(rows.map(row => row.key), MAX_CHOICES);
  return cut(`${rows.length} rows (${keys}) with fields ${limited([...fields.values()], MAX_KEYS)}`);
}
