/**
 * The expression language of interface pages (docs/contracts/interface-pages.md, "Expressions"): calculated columns,
 * chart rows, stat values and row conditions. A small parser and evaluator, so nothing in a definition file is ever
 * executed. Pure: the engine checks expressions with it and the renderer evaluates them.
 *
 *   const expression = compileExpression('Attack / AttackInterval');
 *   expression.evaluate({ values: { Attack: 27, AttackInterval: 0.45 } });   // 60
 *
 * Missing data never throws: an unknown name or field gives undefined, and so does arithmetic on it. Only an
 * expression that does too much work throws, with an ExpressionError.
 */

export class ExpressionError extends Error {}

/** Names an expression can use. Lookup goes from the innermost scope outwards. */
export interface Scope {
  values: Record<string, unknown>;
  parent?: Scope;
  /** The row this scope belongs to; an inner row scope sees it as `outer`. */
  row?: unknown;
}

export interface Expression {
  text: string;
  /** Every free name used, e.g. ["Attack", "AttackInterval"]. Row fields inside list functions are included. */
  names: string[];
  evaluate(scope: Scope): unknown;
}

const MAX_LENGTH = 1000;
const MAX_DEPTH = 40;
const MAX_STEPS = 2_000_000;

type Node =
  | { kind: 'literal'; value: unknown }
  | { kind: 'name'; name: string }
  | { kind: 'member'; object: Node; key: Node }
  | { kind: 'unary'; operator: string; value: Node }
  | { kind: 'binary'; operator: string; left: Node; right: Node }
  | { kind: 'choice'; test: Node; yes: Node; no: Node }
  | { kind: 'call'; name: string; args: Node[] };

/* ---------- Reading ---------- */

interface Token {
  type: 'number' | 'string' | 'name' | 'operator' | 'end';
  text: string;
  value?: string | number;
  at: number;
}

const operators = ['&&', '||', '??', '==', '!=', '<=', '>=', '<', '>', '+', '-', '*', '/', '%', '!', '?', ':', '(', ')', '[', ']', '.', ','];
const escapes: Record<string, string> = {
  n: '\n',
  t: '\t',
};

function tokenise(text: string): Token[] {
  const tokens: Token[] = [];
  let position = 0;
  while (position < text.length) {
    const rest = text.slice(position);
    const space = /^\s+/.exec(rest);
    if (space) {
      position += space[0].length;
      continue;
    }
    const number = /^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?/i.exec(rest);
    if (number) {
      tokens.push({ type: 'number', text: number[0], value: Number(number[0]), at: position });
      position += number[0].length;
      continue;
    }
    const name = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(rest);
    if (name) {
      tokens.push({ type: 'name', text: name[0], at: position });
      position += name[0].length;
      continue;
    }
    const quote = rest[0];
    if (quote === '"' || quote === "'") {
      let value = '';
      let index = 1;
      while (index < rest.length && rest[index] !== quote) {
        if (rest[index] === '\\') {
          index += 1;
          value += escapes[rest[index]] ?? rest[index] ?? '';
        } else {
          value += rest[index];
        }
        index += 1;
      }
      if (index >= rest.length) {
        throw new ExpressionError(`Text starting at character ${position + 1} has no closing quote.`);
      }
      tokens.push({ type: 'string', text: rest.slice(0, index + 1), value, at: position });
      position += index + 1;
      continue;
    }
    const operator = operators.find(item => rest.startsWith(item));
    if (!operator) {
      throw new ExpressionError(`"${quote}" at character ${position + 1} is not allowed in an expression.`);
    }
    if (rest.startsWith('===') || rest.startsWith('!==')) {
      tokens.push({ type: 'operator', text: operator, at: position });
      position += 3;
      continue;
    }
    tokens.push({ type: 'operator', text: operator, at: position });
    position += operator.length;
  }
  tokens.push({ type: 'end', text: 'the end', at: text.length });
  return tokens;
}

/** Lowest binding first. */
const levels: string[][] = [
  ['??'],
  ['||'],
  ['&&'],
  ['==', '!='],
  ['<', '<=', '>', '>='],
  ['+', '-'],
  ['*', '/', '%'],
];

class Parser {
  private index = 0;
  private depth = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): Node {
    const node = this.choice();
    const token = this.peek();
    if (token.type !== 'end') {
      throw new ExpressionError(`Unexpected "${token.text}" at character ${token.at + 1}.`);
    }
    return node;
  }

  private peek(): Token {
    return this.tokens[this.index];
  }

  private take(text: string): boolean {
    const token = this.peek();
    if (token.type === 'operator' && token.text === text) {
      this.index += 1;
      return true;
    }
    return false;
  }

  private expect(text: string): void {
    if (!this.take(text)) {
      const token = this.peek();
      throw new ExpressionError(`Expected "${text}" but found ${token.type === 'end' ? token.text : `"${token.text}"`} at character ${token.at + 1}.`);
    }
  }

  private choice(): Node {
    this.depth += 1;
    if (this.depth > MAX_DEPTH) {
      throw new ExpressionError('The expression is nested too deeply.');
    }
    const test = this.binary(0);
    let node = test;
    if (this.take('?')) {
      const yes = this.choice();
      this.expect(':');
      const no = this.choice();
      node = { kind: 'choice', test, yes, no };
    }
    this.depth -= 1;
    return node;
  }

  private binary(level: number): Node {
    if (level === levels.length) {
      return this.unary();
    }
    let left = this.binary(level + 1);
    while (true) {
      const token = this.peek();
      if (token.type !== 'operator' || !levels[level].includes(token.text)) {
        return left;
      }
      this.index += 1;
      left = {
        kind: 'binary',
        operator: token.text,
        left,
        right: this.binary(level + 1),
      };
    }
  }

  private unary(): Node {
    for (const operator of ['-', '!', '+']) {
      if (this.take(operator)) {
        this.depth += 1;
        if (this.depth > MAX_DEPTH) {
          throw new ExpressionError('The expression is nested too deeply.');
        }
        const value = this.unary();
        this.depth -= 1;
        return { kind: 'unary', operator, value };
      }
    }
    return this.postfix();
  }

  private postfix(): Node {
    let node = this.primary();
    while (true) {
      if (this.take('.')) {
        const token = this.peek();
        if (token.type !== 'name') {
          throw new ExpressionError(`Expected a field name after "." at character ${token.at + 1}.`);
        }
        this.index += 1;
        node = { kind: 'member', object: node, key: { kind: 'literal', value: token.text } };
      } else if (this.take('[')) {
        const key = this.choice();
        this.expect(']');
        node = { kind: 'member', object: node, key };
      } else {
        return node;
      }
    }
  }

  private primary(): Node {
    const token = this.peek();
    if (this.take('(')) {
      const node = this.choice();
      this.expect(')');
      return node;
    }
    this.index += 1;
    if (token.type === 'number' || token.type === 'string') {
      return { kind: 'literal', value: token.value };
    }
    if (token.type !== 'name') {
      throw new ExpressionError(token.type === 'end' ? 'The expression ends too early.' : `Unexpected "${token.text}" at character ${token.at + 1}.`);
    }
    if (token.text === 'true' || token.text === 'false') {
      return { kind: 'literal', value: token.text === 'true' };
    }
    if (token.text === 'null') {
      return { kind: 'literal', value: null };
    }
    if (!this.take('(')) {
      return { kind: 'name', name: token.text };
    }
    const known = Object.hasOwn(functions, token.text) ? functions[token.text] : undefined;
    if (!known) {
      throw new ExpressionError(`There is no function "${token.text}". Available: ${Object.keys(functions).join(', ')}.`);
    }
    const args: Node[] = [];
    if (!this.take(')')) {
      do {
        args.push(this.choice());
      } while (this.take(','));
      this.expect(')');
    }
    if (args.length < known.min || args.length > known.max) {
      throw new ExpressionError(`${token.text}() takes ${known.min === known.max ? known.min : `${known.min} to ${known.max === Infinity ? 'any number of' : known.max}`} values, not ${args.length}.`);
    }
    return { kind: 'call', name: token.text, args };
  }
}

/* ---------- Evaluating ---------- */

interface Run {
  steps: number;
}

function step(run: Run, amount = 1): void {
  run.steps += amount;
  if (run.steps > MAX_STEPS) {
    throw new ExpressionError('The expression does too much work on this much data.');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** `undefined` for a name nothing defines. */
export function lookupName(scope: Scope, name: string): unknown {
  for (let current: Scope | undefined = scope; current; current = current.parent) {
    if (Object.hasOwn(current.values, name)) {
      return current.values[name];
    }
  }
  return undefined;
}

/** An own field or list item. A field name on a list gives that field of every item. */
function member(object: unknown, key: unknown, run: Run): unknown {
  if (Array.isArray(object)) {
    if (typeof key === 'number') {
      return object[key < 0 ? object.length + key : key];
    }
    if (key === 'length') {
      return object.length;
    }
    if (typeof key !== 'string') {
      return undefined;
    }
    step(run, object.length);
    return object.map(item => (isRecord(item) && Object.hasOwn(item, key) ? item[key] : undefined));
  }
  if (isRecord(object) && (typeof key === 'string' || typeof key === 'number') && Object.hasOwn(object, key)) {
    return object[key];
  }
  return undefined;
}

/**
 * What a value means as rows: a list as it is, an object as one row per key (an object value becomes the row itself,
 * a plain value becomes `{ key, value }`).
 */
export function toRows(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  if (!isRecord(value)) {
    return [];
  }
  return Object.entries(value).map(([key, item]) => (isRecord(item) ? { key, ...item } : { key, value: item }));
}

/** The scope an expression sees for one row: its fields, then `row`, `index` (from 0), `value`, `key` and `outer`, then the scope around it. */
export function rowScope(row: unknown, index: number, parent: Scope): Scope {
  const around: Scope = {
    values: {
      row,
      index,
      value: row,
      key: index + 1,
      outer: nearestRow(parent),
    },
    parent,
  };
  return {
    values: isRecord(row) ? row : {},
    parent: around,
    row,
  };
}

function nearestRow(scope: Scope): unknown {
  for (let current: Scope | undefined = scope; current; current = current.parent) {
    if (current.row !== undefined) {
      return current.row;
    }
  }
  return undefined;
}

function truthy(value: unknown): boolean {
  return Boolean(value);
}

/** Numbers before text, text without regard to case; missing values last. */
export function compareValues(left: unknown, right: unknown): number {
  const missingLeft = left === undefined || left === null;
  const missingRight = right === undefined || right === null;
  if (missingLeft || missingRight) {
    return Number(missingLeft) - Number(missingRight);
  }
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }
  if (typeof left === 'number' || typeof right === 'number') {
    return typeof left === 'number' ? -1 : 1;
  }
  return String(left).localeCompare(String(right), undefined, { sensitivity: 'base', numeric: true });
}

function calculate(operator: string, left: unknown, right: unknown): unknown {
  if (operator === '==' || operator === '!=') {
    const same = (left ?? null) === (right ?? null);
    return operator === '==' ? same : !same;
  }
  if (operator === '+' && (typeof left === 'string' || typeof right === 'string')) {
    return `${left ?? ''}${right ?? ''}`;
  }
  if (['<', '<=', '>', '>='].includes(operator)) {
    const comparable = (typeof left === 'number' && typeof right === 'number') || (typeof left === 'string' && typeof right === 'string');
    if (!comparable) {
      return false;
    }
    if (operator === '<') return left < right;
    if (operator === '<=') return left <= right;
    if (operator === '>') return left > right;
    return left >= right;
  }
  const first = finite(left);
  const second = finite(right);
  if (first === undefined || second === undefined) {
    return undefined;
  }
  switch (operator) {
    case '+': return first + second;
    case '-': return first - second;
    case '*': return first * second;
    case '/': return second === 0 ? undefined : first / second;
    case '%': return second === 0 ? undefined : first % second;
    default: return undefined;
  }
}

/** Receives its arguments unevaluated, so a list function can evaluate one of them once per row. */
interface PageFunction {
  min: number;
  max: number;
  /** For the format help: how it is written and what it gives. */
  help: string;
  call(args: Node[], scope: Scope, run: Run): unknown;
}

/** The list in the first argument, with the optional second argument evaluated for each of its rows. */
function mapped(args: Node[], scope: Scope, run: Run): unknown[] {
  const rows = toRows(evaluate(args[0], scope, run));
  if (args.length < 2) {
    return rows;
  }
  return rows.map((row, index) => evaluate(args[1], rowScope(row, index, scope), run));
}

function numbers(values: unknown[]): number[] {
  return values.map(finite).filter((value): value is number => value !== undefined);
}

function math(help: string, apply: (value: number) => number): PageFunction {
  return {
    min: 1,
    max: 1,
    help,
    call: (args, scope, run) => {
      const value = finite(evaluate(args[0], scope, run));
      return value === undefined ? undefined : finite(apply(value));
    },
  };
}

/** min and max take plain numbers, one list, or a list and a value per row. */
function extreme(help: string, pick: (values: number[]) => number): PageFunction {
  return {
    min: 1,
    max: Infinity,
    help,
    call: (args, scope, run) => {
      const first = evaluate(args[0], scope, run);
      let values: unknown[];
      if (Array.isArray(first) || isRecord(first)) {
        values = mapped(args, scope, run);
      } else {
        values = [first, ...args.slice(1).map(argument => evaluate(argument, scope, run))];
      }
      const usable = numbers(values);
      return usable.length ? pick(usable) : undefined;
    },
  };
}

const functions: Record<string, PageFunction> = {
  min: extreme('min(a, b) or min(list, value)', values => values.reduce((best, value) => Math.min(best, value))),
  max: extreme('max(a, b) or max(list, value)', values => values.reduce((best, value) => Math.max(best, value))),
  abs: math('abs(x)', Math.abs),
  floor: math('floor(x)', Math.floor),
  ceil: math('ceil(x)', Math.ceil),
  sqrt: math('sqrt(x)', Math.sqrt),
  round: {
    min: 1,
    max: 2,
    help: 'round(x, digits)',
    call: (args, scope, run) => {
      const value = finite(evaluate(args[0], scope, run));
      const digits = args[1] ? finite(evaluate(args[1], scope, run)) ?? 0 : 0;
      if (value === undefined) {
        return undefined;
      }
      const scale = 10 ** Math.max(0, Math.min(10, Math.round(digits)));
      return Math.round(value * scale) / scale;
    },
  },
  pow: {
    min: 2,
    max: 2,
    help: 'pow(x, y)',
    call: (args, scope, run) => {
      const base = finite(evaluate(args[0], scope, run));
      const exponent = finite(evaluate(args[1], scope, run));
      return base === undefined || exponent === undefined ? undefined : finite(base ** exponent);
    },
  },
  sum: {
    min: 1,
    max: 2,
    help: 'sum(list, value)',
    call: (args, scope, run) => {
      const values = numbers(mapped(args, scope, run));
      return values.length ? values.reduce((total, value) => total + value, 0) : undefined;
    },
  },
  avg: {
    min: 1,
    max: 2,
    help: 'avg(list, value)',
    call: (args, scope, run) => {
      const values = numbers(mapped(args, scope, run));
      return values.length ? values.reduce((total, value) => total + value, 0) / values.length : undefined;
    },
  },
  count: {
    min: 1,
    max: 2,
    help: 'count(list, condition)',
    call: (args, scope, run) => {
      const values = mapped(args, scope, run);
      return args.length < 2 ? values.length : values.filter(truthy).length;
    },
  },
  len: {
    min: 1,
    max: 1,
    help: 'len(list or text)',
    call: (args, scope, run) => {
      const value = evaluate(args[0], scope, run);
      return typeof value === 'string' ? value.length : toRows(value).length;
    },
  },
  first: {
    min: 1,
    max: 2,
    help: 'first(list, value)',
    call: (args, scope, run) => mapped(args, scope, run)[0],
  },
  last: {
    min: 1,
    max: 2,
    help: 'last(list, value)',
    call: (args, scope, run) => mapped(args, scope, run).at(-1),
  },
  find: {
    min: 2,
    max: 2,
    help: 'find(list, condition)',
    call: (args, scope, run) => {
      const rows = toRows(evaluate(args[0], scope, run));
      return rows.find((row, index) => truthy(evaluate(args[1], rowScope(row, index, scope), run)));
    },
  },
  filter: {
    min: 2,
    max: 2,
    help: 'filter(list, condition)',
    call: (args, scope, run) => {
      const rows = toRows(evaluate(args[0], scope, run));
      return rows.filter((row, index) => truthy(evaluate(args[1], rowScope(row, index, scope), run)));
    },
  },
  map: {
    min: 2,
    max: 2,
    help: 'map(list, value)',
    call: mapped,
  },
  if: {
    min: 3,
    max: 3,
    help: 'if(condition, a, b)',
    call: (args, scope, run) => evaluate(truthy(evaluate(args[0], scope, run)) ? args[1] : args[2], scope, run),
  },
};

export const EXPRESSION_FUNCTIONS: readonly string[] = Object.values(functions).map(item => item.help);

function evaluate(node: Node, scope: Scope, run: Run): unknown {
  step(run);
  switch (node.kind) {
    case 'literal':
      return node.value;
    case 'name':
      return lookupName(scope, node.name);
    case 'member':
      return member(evaluate(node.object, scope, run), evaluate(node.key, scope, run), run);
    case 'choice':
      return evaluate(truthy(evaluate(node.test, scope, run)) ? node.yes : node.no, scope, run);
    case 'call':
      return functions[node.name].call(node.args, scope, run);
    case 'unary': {
      const value = evaluate(node.value, scope, run);
      if (node.operator === '!') {
        return !truthy(value);
      }
      const number = finite(value);
      if (number === undefined) {
        return undefined;
      }
      return node.operator === '-' ? -number : number;
    }
    case 'binary': {
      const left = evaluate(node.left, scope, run);
      if (node.operator === '&&') {
        return truthy(left) ? evaluate(node.right, scope, run) : left;
      }
      if (node.operator === '||') {
        return truthy(left) ? left : evaluate(node.right, scope, run);
      }
      if (node.operator === '??') {
        return left ?? evaluate(node.right, scope, run);
      }
      return calculate(node.operator, left, evaluate(node.right, scope, run));
    }
  }
}

function collectNames(node: Node, names: Set<string>): void {
  switch (node.kind) {
    case 'literal':
      return;
    case 'name':
      names.add(node.name);
      return;
    case 'member':
      collectNames(node.object, names);
      collectNames(node.key, names);
      return;
    case 'unary':
      collectNames(node.value, names);
      return;
    case 'binary':
      collectNames(node.left, names);
      collectNames(node.right, names);
      return;
    case 'choice':
      collectNames(node.test, names);
      collectNames(node.yes, names);
      collectNames(node.no, names);
      return;
    case 'call':
      node.args.forEach(argument => collectNames(argument, names));
  }
}

const compiled = new Map<string, Expression>();

/** Throws an ExpressionError saying what is wrong and where. Results are cached by text. */
export function compileExpression(text: string): Expression {
  const cached = compiled.get(text);
  if (cached) {
    return cached;
  }
  if (!text.trim()) {
    throw new ExpressionError('The expression is empty.');
  }
  if (text.length > MAX_LENGTH) {
    throw new ExpressionError(`The expression is longer than ${MAX_LENGTH} characters.`);
  }
  const root = new Parser(tokenise(text)).parse();
  const names = new Set<string>();
  collectNames(root, names);
  const expression: Expression = {
    text,
    names: [...names],
    evaluate: scope => evaluate(root, scope, { steps: 0 }),
  };
  if (compiled.size >= 1000) {
    compiled.clear();
  }
  compiled.set(text, expression);
  return expression;
}
