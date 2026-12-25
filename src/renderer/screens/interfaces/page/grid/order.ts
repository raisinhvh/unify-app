/**
 * The order of the balance sheet's lines: rows under their group's heading, sorted inside each group, without the
 * ones the name filter hides. Pure. Works on row keys, so a line keeps its identity while its values change.
 */
import { compareValues } from '@engine/unify/pageExpression';

export interface GridSort {
  column: string;
  descending: boolean;
}

export type GridLine =
  | { kind: 'group'; id: string; label: string; count: number }
  | { kind: 'row'; id: string; key: string; index: number };

export interface OrderOptions {
  /** Row keys in the order of the file. */
  keys: readonly string[];
  nameOf: (key: string) => string;
  /** Absent: no groups. */
  groupOf?: (key: string) => string;
  sort?: GridSort;
  valueOf: (key: string, column: string) => unknown;
  filter: string;
}

export interface GridOrder {
  lines: GridLine[];
  /** The row keys alone, by row index. */
  keys: string[];
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

/** Rows without a value stay last in both directions. */
function sorted(keys: readonly string[], { sort, valueOf }: OrderOptions): string[] {
  if (!sort) {
    return [...keys];
  }
  const values = new Map(keys.map(key => [key, valueOf(key, sort.column)]));
  const sign = sort.descending ? -1 : 1;
  return [...keys].sort((left, right) => {
    const first = values.get(left);
    const second = values.get(right);
    if (isEmpty(first) || isEmpty(second)) {
      return Number(isEmpty(first)) - Number(isEmpty(second));
    }
    return sign * compareValues(first, second);
  });
}

export function orderRows(options: OrderOptions): GridOrder {
  const { groupOf } = options;
  const words = options.filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = options.keys.filter(key => {
    const name = options.nameOf(key).toLowerCase();
    return words.every(word => name.includes(word));
  });
  const groups = new Map<string, string[]>();
  for (const key of shown) {
    const group = groupOf?.(key) ?? '';
    const members = groups.get(group);
    if (members) {
      members.push(key);
    } else {
      groups.set(group, [key]);
    }
  }
  const lines: GridLine[] = [];
  const keys: string[] = [];
  groups.forEach((members, group) => {
    if (groupOf) {
      lines.push({
        kind: 'group',
        id: `group:${group}`,
        label: group || 'No group',
        count: members.length,
      });
    }
    for (const key of sorted(members, options)) {
      lines.push({
        kind: 'row',
        id: `row:${key}`,
        key,
        index: keys.length,
      });
      keys.push(key);
    }
  });
  return {
    lines,
    keys,
  };
}

/** A click on a header: up, down, then back to the order of the file. */
export function nextSort(sort: GridSort | undefined, column: string): GridSort | undefined {
  if (sort?.column !== column) {
    return {
      column,
      descending: false,
    };
  }
  return sort.descending ? undefined : { column, descending: true };
}
