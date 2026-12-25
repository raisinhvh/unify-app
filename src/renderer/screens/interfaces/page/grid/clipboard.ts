/**
 * Ranges of the balance sheet as tab-separated text, the way Google Sheets and Excel write and read them. Pure.
 * Numbers go out with every digit and no thousands separator, so a copy never loses anything.
 */

function cellToText(value: unknown): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value === 'boolean') {
    return value ? 'TRUE' : 'FALSE';
  }
  const text = String(value);
  return /["\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toText(rows: readonly (readonly unknown[])[]): string {
  return rows.map(row => row.map(cellToText).join('\t')).join('\n');
}

/** Rows of cells. A cell in quotes may hold tabs and line breaks; the last line break of a copied range is not a row. */
export function fromText(text: string): string[][] {
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  let index = 0;
  const endCell = () => {
    rows[rows.length - 1].push(cell);
    cell = '';
  };
  const source = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  while (index < source.length) {
    const letter = source[index];
    if (quoted) {
      if (letter === '"' && source[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (letter === '"') {
        quoted = false;
      } else {
        cell += letter;
      }
    } else if (letter === '"' && cell === '') {
      quoted = true;
    } else if (letter === '\t') {
      endCell();
    } else if (letter === '\n') {
      endCell();
      rows.push([]);
    } else {
      cell += letter;
    }
    index += 1;
  }
  endCell();
  return rows;
}
