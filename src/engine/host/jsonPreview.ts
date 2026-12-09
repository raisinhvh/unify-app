/** A JSON-looking preview that never serializes large edit bodies or traverses beyond the cap. */
export function previewJson(value: unknown, max = 500): string {
  const parts: string[] = [];
  let remaining = max;
  const seen = new WeakSet<object>();
  const push = (text: string): void => {
    if (remaining <= 0) return;
    parts.push(text.slice(0, remaining));
    remaining -= Math.min(text.length, remaining);
  };
  const visit = (item: unknown, depth: number): void => {
    if (remaining <= 0) return;
    if (typeof item === 'string') { push(JSON.stringify(item.slice(0, remaining))); return; }
    if (item === null || typeof item !== 'object') { push(JSON.stringify(item) ?? 'null'); return; }
    if (depth > 20 || seen.has(item)) { push('"[truncated]"'); return; }
    seen.add(item);
    const array = Array.isArray(item);
    push(array ? '[' : '{');
    if (array) {
      for (let index = 0; index < item.length && remaining > 0; index++) {
        if (index) push(',');
        visit(item[index], depth + 1);
      }
    } else {
      let first = true;
      for (const key of Object.keys(item)) {
        if (remaining <= 0) break;
        if (!first) push(',');
        first = false;
        push(JSON.stringify(key.slice(0, remaining)));
        push(':');
        visit((item as Record<string, unknown>)[key], depth + 1);
      }
    }
    push(array ? ']' : '}');
  };
  visit(value, 0);
  return parts.join('');
}
