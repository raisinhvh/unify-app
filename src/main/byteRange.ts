/**
 * Reads a single `Range: bytes=…` header. Media elements need it: without ranges they cannot seek, and Safari does
 * not play at all.
 *
 * undefined means send the whole file (no range, or a form that may be ignored), 'unsatisfiable' means answer 416.
 */
export function parseByteRange(header: string | null | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec((header || '').trim());
  if (!match || (!match[1] && !match[2])) return undefined;
  if (!match[1]) {
    const length = Number(match[2]);
    return length > 0 && size > 0 ? { start: Math.max(0, size - length), end: size - 1 } : 'unsatisfiable';
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (match[2] && Number(match[2]) < start) return undefined;
  return start < size ? { start, end } : 'unsatisfiable';
}
