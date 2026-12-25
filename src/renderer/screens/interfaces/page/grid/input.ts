/**
 * What the user types into a cell of the balance sheet, as a plain number or as a change of the present value
 * (`+10%`, `*1.2`, `-5`), and the arithmetic behind it. Pure, so it can be tested without a page.
 *
 *   parseTyped('+10%', {})   { kind: 'change', change: { operation: 'percent', amount: 10 } }
 *   applyChange(12, { operation: 'percent', amount: 10 })   13.2
 */

export type ChangeOperation = 'add' | 'percent' | 'multiply' | 'divide';

export interface Change {
  operation: ChangeOperation;
  amount: number;
}

export type Typed =
  | { kind: 'set'; value: number }
  | { kind: 'change'; change: Change }
  | { kind: 'invalid'; message: string };

export interface TypedOptions {
  /** The column's unit, accepted behind the number. */
  unit?: string;
  /** `-5` takes 5 away instead of meaning the number -5. */
  minusSubtracts?: boolean;
}

export interface Limits {
  min?: number;
  max?: number;
}

const numberPattern = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const mostDecimals = 10;

/** `1,200`, `1 200` and `1_200` are 1200; `0,5` is 0.5, as many keyboards write it. */
export function parseNumber(text: string, unit?: string): number | undefined {
  let plain = text.trim().replace(/[−–]/g, '-');
  if (unit && plain.toLowerCase().endsWith(unit.toLowerCase())) {
    plain = plain.slice(0, -unit.length).trim();
  }
  if (/^[+-]?\d{1,3}([,   _]\d{3})+(\.\d*)?$/.test(plain)) {
    plain = plain.replace(/[,   _]/g, '');
  } else if (/^[+-]?\d*,\d+$/.test(plain)) {
    plain = plain.replace(',', '.');
  }
  if (!numberPattern.test(plain)) {
    return undefined;
  }
  const value = Number(plain);
  return Number.isFinite(value) ? value : undefined;
}

function invalid(message: string): Typed {
  return {
    kind: 'invalid',
    message,
  };
}

function change(operation: ChangeOperation, amount: number): Typed {
  return {
    kind: 'change',
    change: {
      operation,
      amount,
    },
  };
}

function parseScale(sign: string, rest: string): Typed {
  const percent = rest.endsWith('%');
  const amount = parseNumber(percent ? rest.slice(0, -1) : rest);
  if (amount === undefined) {
    return invalid(`Type a number after ${sign}`);
  }
  const factor = percent ? amount / 100 : amount;
  if (sign === '/') {
    return factor === 0 ? invalid('Cannot divide by 0') : change('divide', factor);
  }
  return change('multiply', factor);
}

export function parseTyped(text: string, options: TypedOptions = {}): Typed {
  const typed = text.trim().replace(/[−–]/g, '-');
  if (!typed) {
    return invalid('Type a number');
  }
  if (typed.startsWith('=')) {
    const value = parseNumber(typed.slice(1), options.unit);
    return value === undefined ? invalid('Type a number after =') : { kind: 'set', value };
  }
  const scale = /^([*x×/])\s*(.*)$/i.exec(typed);
  if (scale) {
    return parseScale(scale[1] === '/' ? '/' : '*', scale[2]);
  }
  const signed = /^[+-]/.test(typed);
  if (typed.endsWith('%') && options.unit !== '%') {
    const amount = parseNumber(typed.slice(0, -1));
    if (amount === undefined) {
      return invalid('This is not a number');
    }
    return signed ? change('percent', amount) : invalid(`Type *${amount}% to scale or +${amount}% to add`);
  }
  if (typed.endsWith('%') && signed) {
    const amount = parseNumber(typed.slice(0, -1));
    return amount === undefined ? invalid('This is not a number') : change('percent', amount);
  }
  const value = parseNumber(typed, options.unit);
  if (value === undefined) {
    return invalid('This is not a number');
  }
  if (typed.startsWith('+') || (typed.startsWith('-') && options.minusSubtracts)) {
    return change('add', value);
  }
  return {
    kind: 'set',
    value,
  };
}

/** Digits after the point in the shortest writing of the number. */
export function decimalsOf(value: number): number {
  const [digits, exponent] = String(value).toLowerCase().split('e');
  const decimals = digits.split('.')[1]?.length ?? 0;
  return Math.max(0, decimals - Number(exponent ?? 0));
}

/**
 * Takes the noise out of a calculated number: 13.200000000000001 becomes 13.2, 33.33333333 becomes 33.333. Keeps at
 * least 3 decimals and at least 3 meaningful digits, so small values are not flattened.
 */
export function tidy(value: number, decimals = 0): number {
  if (!Number.isFinite(value) || value === 0) {
    return value;
  }
  const leadingZeros = Math.max(0, -Math.floor(Math.log10(Math.abs(value))) - 1);
  const digits = Math.min(mostDecimals, Math.max(decimals, 3, leadingZeros + 3));
  return Number(value.toFixed(digits));
}

export function applyChange(value: number, { operation, amount }: Change): number {
  const decimals = Math.max(decimalsOf(value), operation === 'add' ? decimalsOf(amount) : 0);
  if (operation === 'add') {
    return tidy(value + amount, decimals);
  }
  if (operation === 'percent') {
    return tidy(value * (1 + amount / 100), decimals);
  }
  return tidy(operation === 'multiply' ? value * amount : value / amount, decimals);
}

export function brokenLimit(value: number, limits: Limits): 'min' | 'max' | undefined {
  if (limits.min !== undefined && value < limits.min) {
    return 'min';
  }
  return limits.max !== undefined && value > limits.max ? 'max' : undefined;
}

export function clampTo(value: number, limits: Limits): number {
  const atLeast = limits.min === undefined ? value : Math.max(limits.min, value);
  return limits.max === undefined ? atLeast : Math.min(limits.max, atLeast);
}

/** What one Alt+Up adds: the column's step, or one in the last digit that is written. */
export function stepFor(value: number, step?: number): number {
  return step && step > 0 ? step : Number((10 ** -decimalsOf(value)).toFixed(mostDecimals));
}

export function parseBoolean(text: string): boolean | undefined {
  const word = text.trim().toLowerCase();
  if (['true', 'yes', 'on', '1'].includes(word)) {
    return true;
  }
  return ['false', 'no', 'off', '0'].includes(word) ? false : undefined;
}
