/**
 * Reads Luau table rows and remembers where every editable literal stands, for tableSource.ts. Works on tokens, not on
 * a full syntax tree: it only has to find one table and split it into rows and fields.
 */
import type { PageScalar, TableCell, TableRow } from './interfacePage';
import { lexLuau, linesIn, numberValue, pairs, type Token } from './luauLexer';
import { compileExpression } from './pageExpression';

export interface LocatedCell {
  cell: TableCell;
  /** The literal's own characters, only for editable cells. */
  start?: number;
  end?: number;
  quote?: string;
}

export interface LocatedRow {
  row: TableRow;
  /** By field path. More than one when the file names the field twice. */
  locations: Record<string, LocatedCell[]>;
}

const maxDepth = 64;

/** The result of plain arithmetic on numbers (`1 / 6`), undefined for anything else. */
export function arithmetic(raw: string): number | undefined {
  if (raw.includes('--')) {
    return undefined;
  }
  const tokens = lexLuau(raw);
  const isPlain = tokens.every(token => token.kind === 'number' || ['+', '-', '*', '/', '(', ')'].includes(token.text));
  if (!tokens.length || !isPlain) {
    return undefined;
  }
  try {
    const expression = tokens.map(token => (token.kind === 'number' ? String(numberValue(token.text)) : token.text)).join(' ');
    const value = compileExpression(expression).evaluate({ values: {} });
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** One `Key = value`, `["Key"] = value` or list entry; `from` and `to` are the value's tokens. */
interface Entry {
  key: string;
  /** False for a computed key such as `[Class.Tank]`, whose `key` is its text. */
  isLiteralKey: boolean;
  from: number;
  to: number;
  line: number;
}

class LuauFile {
  private readonly tokens: Token[];
  private readonly closing: Map<number, number>;
  private readonly lineAt: (offset: number) => number;

  constructor(private readonly source: string) {
    this.tokens = lexLuau(source);
    this.closing = pairs(this.tokens);
    this.lineAt = linesIn(source);
  }

  private text(index: number): string {
    return this.tokens[index]?.text ?? '';
  }

  private isName(index: number): boolean {
    return this.tokens[index]?.kind === 'name';
  }

  /** Index behind `A.B.C` starting at `from`, which has to be a name. */
  private afterName(from: number): number {
    let index = from + 1;
    while (this.text(index) === '.' && this.isName(index + 1)) {
      index += 2;
    }
    return index;
  }

  private name(from: number): string {
    let result = '';
    for (let index = from; index < this.afterName(from); index++) {
      result += this.text(index);
    }
    return result;
  }

  /** The `{` of a table that starts here, also inside one call such as `table.freeze({ ... })`. */
  private tableStart(from: number): number | undefined {
    if (this.text(from) === '{') {
      return from;
    }
    if (!this.isName(from)) {
      return undefined;
    }
    const call = this.afterName(from);
    return this.text(call) === '(' && this.text(call + 1) === '{' ? call + 1 : undefined;
  }

  /** The name that `return Name` or `return table.freeze(Name)` gives back. */
  private returnedName(from: number): string | undefined {
    if (!this.isName(from)) {
      return undefined;
    }
    const behind = this.afterName(from);
    if (this.text(behind) !== '(') {
      return this.name(from);
    }
    return this.isName(behind + 1) ? this.name(behind + 1) : undefined;
  }

  /** Index of the `=` of an assignment to the name at `from`, stepping over the type of a typed local. */
  private assignment(from: number): number | undefined {
    let index = this.afterName(from);
    if (this.text(index) === ':' && this.text(from - 1) === 'local') {
      index++;
      while (index < this.tokens.length && this.text(index) !== '=') {
        index = (this.closing.get(index) ?? index) + 1;
      }
    }
    return this.text(index) === '=' ? index : undefined;
  }

  /** Every named table outside other brackets, and what the file returns. */
  private findTables(): { named: Map<string, number>; returned?: number } {
    const named = new Map<string, number>();
    let returned: number | undefined;
    let returnedName: string | undefined;
    for (let index = 0; index < this.tokens.length; index++) {
      if (this.text(index) === 'return') {
        // The last one is the module's own.
        returned = this.tableStart(index + 1);
        returnedName = this.returnedName(index + 1);
        continue;
      }
      if (this.isName(index) && this.text(index - 1) !== '.') {
        const equals = this.assignment(index);
        const start = equals === undefined ? undefined : this.tableStart(equals + 1);
        const name = this.name(index);
        const earlier = named.get(name);
        // The first one with something in it: a later `Cards = {}` in a function only empties it.
        if (start !== undefined && (earlier === undefined || this.closing.get(earlier) === earlier + 1)) {
          named.set(name, start);
        }
      }
      index = this.closing.get(index) ?? index;
    }
    return {
      named,
      returned: returned ?? (returnedName ? named.get(returnedName) : undefined),
    };
  }

  private isTable(entry: Entry): boolean {
    return this.text(entry.from) === '{' && this.closing.get(entry.from) === entry.to - 1;
  }

  find(path: string): number {
    const missing = new Error(path ? `There is no table called ${path}.` : 'The file does not return a table.');
    const { named, returned } = this.findTables();
    const names = path.split('.').filter(Boolean);
    let root = names.length ? undefined : returned;
    let used = names.length;
    for (; used > 0 && root === undefined; used--) {
      root = named.get(names.slice(0, used).join('.'));
      if (root !== undefined) {
        break;
      }
    }
    for (const part of names.slice(used)) {
      const next = root === undefined ? undefined : this.entries(root).find(entry => entry.key === part);
      root = next && this.isTable(next) ? next.from : undefined;
    }
    if (root === undefined) {
      throw missing;
    }
    return root;
  }

  entries(open: number): Entry[] {
    const close = this.closing.get(open) ?? open;
    const result: Entry[] = [];
    let position = 0;
    for (let index = open + 1; index < close; index++) {
      if (this.text(index) === ',' || this.text(index) === ';') {
        continue;
      }
      const start = index;
      while (index < close && this.text(index) !== ',' && this.text(index) !== ';') {
        index = (this.closing.get(index) ?? index) + 1;
      }
      const entry = {
        key: '',
        isLiteralKey: true,
        from: start,
        to: index,
        line: this.lineAt(this.tokens[start].start),
      };
      const bracketEnd = this.text(start) === '[' ? this.closing.get(start) : undefined;
      if (this.isName(start) && this.text(start + 1) === '=') {
        entry.key = this.text(start);
        entry.from = start + 2;
      } else if (bracketEnd !== undefined && this.text(bracketEnd + 1) === '=') {
        const inside = this.tokens[start + 1];
        const isSingle = bracketEnd === start + 2;
        entry.from = bracketEnd + 2;
        if (isSingle && inside.kind === 'string') {
          entry.key = inside.value ?? '';
        } else {
          entry.key = this.source.slice(inside.start, this.tokens[bracketEnd - 1].end);
          entry.isLiteralKey = isSingle && inside.kind === 'number';
        }
      } else {
        position++;
        entry.key = String(position);
      }
      if (entry.from < entry.to) {
        result.push(entry);
      }
    }
    return result;
  }

  /** The comment behind a value on its line, unless another field comes first. */
  private note(to: number): string | undefined {
    const last = this.tokens[to - 1];
    const separator = [',', ';'].includes(this.text(to));
    const next = this.tokens[separator ? to + 1 : to];
    const newline = this.source.indexOf('\n', last.end);
    const lineEnd = newline < 0 ? this.source.length : newline;
    const behind = this.source.slice(last.end, Math.min(lineEnd, next?.start ?? lineEnd));
    return /--(?!\[)([^\r\n]*)/.exec(behind)?.[1].trim() || undefined;
  }

  private literal(from: number, to: number): { value: PageScalar; quote?: string } | undefined {
    const first = this.tokens[from];
    if (to === from + 2 && first.text === '-' && this.tokens[from + 1].kind === 'number') {
      return { value: -numberValue(this.text(from + 1)) };
    }
    if (to !== from + 1) {
      return undefined;
    }
    if (first.kind === 'number') {
      return { value: numberValue(first.text) };
    }
    if (first.kind === 'string') {
      return { value: first.value ?? '', quote: first.text[0] };
    }
    return first.text === 'true' || first.text === 'false' ? { value: first.text === 'true' } : undefined;
  }

  private cell(entry: Entry, isReachable: boolean): LocatedCell {
    const start = this.tokens[entry.from].start;
    const { end } = this.tokens[entry.to - 1];
    const raw = this.source.slice(start, end);
    const literal = this.literal(entry.from, entry.to);
    const isNumber = typeof literal?.value !== 'number' || Number.isFinite(literal.value);
    const editable = isReachable && literal !== undefined && isNumber;
    const note = this.note(entry.to);
    const cell: TableCell = {
      value: isNumber ? literal?.value ?? arithmetic(raw) ?? null : null,
      editable,
      line: this.lineAt(start),
      ...(editable ? {} : { raw }),
      ...(note ? { note } : {}),
    };
    return editable ? { cell, start, end, quote: literal.quote } : { cell };
  }

  /** `isReachable`: a dotted field path leads here, so the cell can be named in an edit. */
  private readFields(open: number, prefix: string, isReachable: boolean, depth: number, found: LocatedRow): void {
    if (depth > maxDepth) {
      throw new Error('The table is nested too deeply.');
    }
    const add = (path: string, located: LocatedCell) => {
      // Defined, not assigned: `__proto__` is a field like any other here.
      Object.defineProperty(found.row.cells, path, {
        value: located.cell,
        writable: true,
        enumerable: true,
        configurable: true,
      });
      (found.locations[path] ??= []).push(located);
    };
    const fields = this.entries(open);
    const isPlainList = fields.length > 0 && fields.every(field => /^\d+$/.test(field.key) && !this.isTable(field));
    if (isPlainList && prefix) {
      const { start } = this.tokens[open];
      const { end } = this.tokens[this.closing.get(open)!];
      add(prefix, {
        cell: {
          value: null,
          editable: false,
          raw: this.source.slice(start, end),
          line: this.lineAt(start),
        },
      });
      return;
    }
    for (const field of fields) {
      const path = prefix ? `${prefix}.${field.key}` : field.key;
      const isFieldReachable = isReachable && field.isLiteralKey && !field.key.includes('.');
      if (this.isTable(field)) {
        this.readFields(field.from, path, isFieldReachable, depth + 1, found);
      } else {
        add(path, this.cell(field, isFieldReachable));
      }
    }
  }

  rows(open: number): LocatedRow[] {
    return this.entries(open).filter(entry => this.isTable(entry)).map(entry => {
      const found: LocatedRow = {
        row: {
          key: entry.key,
          line: entry.line,
          cells: {},
        },
        locations: Object.create(null),
      };
      this.readFields(entry.from, '', true, 0, found);
      return found;
    });
  }
}

/** Throws when the file has unmatched brackets or no table at `path` (empty: the table the file returns). */
export function scanLuau(source: string, path: string): LocatedRow[] {
  const file = new LuauFile(source);
  return file.rows(file.find(path));
}
