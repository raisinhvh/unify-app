/** Offset-preserving Luau lexer for tableSource. Comments are trivia; tokens retain literal spans. */
export interface Token {
  text: string;
  start: number;
  end: number;
  kind: 'name' | 'number' | 'string' | 'long' | 'symbol';
  value?: string;
}

function longOpen(source: string, at: number): { marks: string; end: number } | undefined {
  if (source[at] !== '[') return undefined;
  let end = at + 1;
  while (source[end] === '=') end++;
  return source[end] === '[' ? { marks: source.slice(at + 1, end), end: end + 1 } : undefined;
}

/** Index behind a quoted string that starts at `at`. An unfinished one ends with its line. */
function afterQuoted(source: string, at: number): number {
  const quote = source[at];
  let index = at + 1;
  while (index < source.length) {
    if (source[index] === '\\') {
      index += source.startsWith('\r\n', index + 1) ? 3 : 2;
    } else if (source[index] === quote) {
      return index + 1;
    } else if (source[index] === '\n') {
      return index;
    } else {
      index++;
    }
  }
  return source.length;
}

/** Index behind a backtick string that starts at `at`; its `{ ... }` parts hold code, with strings of their own. */
function afterInterpolated(source: string, at: number): number {
  let index = at + 1;
  let braces = 0;
  while (index < source.length) {
    const char = source[index];
    if (braces > 0 && (char === '"' || char === "'")) {
      index = afterQuoted(source, index);
    } else if (char === '\\') {
      index += 2;
    } else if (char === '`' && braces === 0) {
      return index + 1;
    } else if (char === '`') {
      index = afterInterpolated(source, index);
    } else {
      braces += Number(char === '{') - Number(char === '}' && braces > 0);
      index++;
    }
  }
  return source.length;
}

export function lexLuau(source: string): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < source.length;) {
    const start = i;
    const char = source[i];
    if (/\s/.test(char) || char === '\ufeff') { i++; continue; }
    if (char === '-' && source[i + 1] === '-') {
      i += 2;
      const open = longOpen(source, i);
      if (open) {
        const close = source.indexOf(`]${open.marks}]`, open.end);
        i = close < 0 ? source.length : close + open.marks.length + 2;
      } else {
        while (i < source.length && source[i] !== '\r' && source[i] !== '\n') i++;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      i = afterQuoted(source, i);
      const text = source.slice(start, i);
      tokens.push({ text, start, end: i, kind: 'string', value: decodeString(text) });
      continue;
    }
    if (char === '`') {
      i = afterInterpolated(source, i);
      tokens.push({ text: source.slice(start, i), start, end: i, kind: 'long' });
      continue;
    }
    const long = longOpen(source, i);
    if (long) {
      const close = source.indexOf(`]${long.marks}]`, long.end);
      i = close < 0 ? source.length : close + long.marks.length + 2;
      tokens.push({ text: source.slice(start, i), start, end: i, kind: 'long' });
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      i++;
      while (i < source.length && /[A-Za-z_0-9]/.test(source[i])) i++;
      tokens.push({ text: source.slice(start, i), start, end: i, kind: 'name' });
      continue;
    }
    if (/[0-9]/.test(char) || (char === '.' && /[0-9]/.test(source[i + 1] || ''))) {
      const number = /^(?:0[xX][\da-fA-F_]+(?:\.[\da-fA-F_]*)?(?:[pP][+-]?[\d_]+)?|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?[\d_]+)?)/.exec(source.slice(i));
      if (number) {
        i += number[0].length;
        tokens.push({ text: number[0], start, end: i, kind: 'number' });
        continue;
      }
    }
    i++;
    tokens.push({ text: char, start, end: i, kind: 'symbol' });
  }
  return tokens;
}

export function decodeString(text: string): string {
  let result = '';
  for (let i = 1; i < text.length - 1; i++) {
    if (text[i] !== '\\') { result += text[i]; continue; }
    const char = text[++i];
    const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', a: '\x07', '0': '\0' };
    if (char === 'z') {
      while (/\s/.test(text[i + 1] || '')) i++;
    } else if (char === 'u' && text[i + 1] === '{') {
      const close = text.indexOf('}', i + 2);
      const digits = close < 0 ? '' : text.slice(i + 2, close);
      const code = parseInt(digits, 16);
      if (/^[\da-fA-F]{1,6}$/.test(digits) && code <= 0x10ffff) {
        result += String.fromCodePoint(code);
        i = close;
      } else {
        result += 'u';
      }
    } else if (char === 'x' && /^[\da-fA-F]{2}$/.test(text.slice(i + 1, i + 3))) {
      result += String.fromCharCode(parseInt(text.slice(i + 1, i + 3), 16)); i += 2;
    } else if (/\d/.test(char || '')) {
      const digits = /^\d{0,2}/.exec(text.slice(i + 1))?.[0] || '';
      result += String.fromCharCode(Number(char + digits)); i += digits.length;
    } else {
      result += escapes[char] ?? char ?? '';
    }
  }
  return result;
}

export function pairs(tokens: readonly Token[]): Map<number, number> {
  const result = new Map<number, number>();
  const stack: number[] = [];
  // A map: a plain object would also answer to a variable called `constructor`.
  const closes = new Map([
    ['}', '{'],
    [']', '['],
    [')', '('],
  ]);
  for (let i = 0; i < tokens.length; i++) {
    const text = tokens[i].text;
    if (text === '{' || text === '[' || text === '(') stack.push(i);
    else if (closes.has(text)) {
      const open = stack.pop();
      if (open === undefined || tokens[open].text !== closes.get(text)) throw new Error('The table has unmatched brackets.');
      result.set(open, i);
    }
  }
  if (stack.length) throw new Error('The table has unmatched brackets.');
  return result;
}

/** Build once per file; binary-search a byte offset for fast per-cell line numbers. */
export function linesIn(source: string): (offset: number) => number {
  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') starts.push(i + 1);
  return (offset: number): number => {
    let lower = 0;
    let upper = starts.length;
    while (lower + 1 < upper) {
      const middle = (lower + upper) >>> 1;
      if (starts[middle] <= offset) lower = middle;
      else upper = middle;
    }
    return lower + 1;
  };
}

export function numberValue(text: string): number {
  const clean = text.replaceAll('_', '');
  if (/^0x/i.test(clean) && (/[pP]/.test(clean) || clean.includes('.'))) {
    const [mantissa, exponent = '0'] = clean.split(/[pP]/);
    const [whole, fraction = ''] = mantissa.slice(2).split('.');
    let decimal = parseInt(whole || '0', 16);
    for (let i = 0; i < fraction.length; i++) decimal += parseInt(fraction[i], 16) / (16 ** (i + 1));
    return decimal * (2 ** Number(exponent));
  }
  return Number(clean);
}
