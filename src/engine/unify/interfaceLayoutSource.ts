/** Patch only block layout literals, preserving definitions' formatting and validating the read-back page. */
import type { BlockLayout } from './interfacePage';
import { parseTree, propertiesSafely, readableId } from './interfaceSyntax';
import { parseInterfaceSource } from './interfaceSource';

interface Edit { start: number; end: number; text: string }

export function patchInterfaceLayout(source: string, layouts: Record<string, BlockLayout>): string {
  const before = parseInterfaceSource(source);
  if (before.fatal || !before.page) throw new Error('Cannot patch a definition without a usable page.');
  const { ts, file, object } = parseTree(source);
  const field = object && propertiesSafely(object, ts).get('blocks');
  const array = field?.initializer;
  if (!array || !ts.isArrayLiteralExpression(array)) throw new Error('blocks must be an array.');
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const indentation = (position: number) => /^[ \t]*/.exec(source.slice(source.lastIndexOf('\n', position - 1) + 1, position))?.[0] ?? '';
  const edits: Edit[] = [];
  const validate = (id: string, value: BlockLayout) => {
    if (![value.x, value.y, value.w, value.h ?? 1].every(Number.isInteger) || value.x < 0 || value.y < 0
      || value.w < 1 || value.x + value.w > 12 || (value.h !== undefined && value.h < 1)) {
      throw new Error(`Invalid layout for "${id}".`);
    }
    if (!before.page?.blocks.some(block => block.id === id)) throw new Error(`Unknown or broken block "${id}".`);
  };
  const text = (value: BlockLayout) => `{ x: ${value.x}, y: ${value.y}, w: ${value.w}${value.h === undefined ? '' : `, h: ${value.h}`} }`;
  const automatic: { id: string; controls: string[]; layout: BlockLayout }[] = [];
  for (const [id, value] of Object.entries(layouts)) {
    validate(id, value);
    const node = array.elements.find(element => ts.isObjectLiteralExpression(element) && readableId(element, ts) === id);
    if (!node || !ts.isObjectLiteralExpression(node)) {
      const block = before.page.blocks.find(item => item.id === id);
      if (!block || block.type !== 'controls') throw new Error(`Block "${id}" cannot be found.`);
      automatic.push({ id, controls: block.controls ?? [], layout: value });
      continue;
    }
    const fields = propertiesSafely(node, ts);
    const current = fields.get('layout');
    if (current) {
      if (ts.isObjectLiteralExpression(current.initializer)) {
        const inner = current.initializer;
        const parts = propertiesSafely(inner, ts);
        if (value.h === undefined && parts.has('h')) {
          edits.push({ start: inner.getStart(file), end: inner.end, text: text(value) });
        } else {
          for (const coordinate of ['x', 'y', 'w', 'h'] as const) {
            if (value[coordinate] === undefined) continue;
            const part = parts.get(coordinate);
            if (part) edits.push({ start: part.initializer.getStart(file), end: part.initializer.end, text: String(value[coordinate]) });
            else {
              const last = inner.properties[inner.properties.length - 1];
              const position = last ? last.end + (inner.properties.hasTrailingComma ? 1 : 0) : inner.getStart(file) + 1;
              const separator = source.slice(inner.getStart(file), inner.end).includes('\n')
                ? `${eol}${indentation(last?.getStart(file) ?? inner.getStart(file)) || `${indentation(inner.getStart(file))}  `}`
                : ' ';
              edits.push({ start: position, end: position, text: `${last && !inner.properties.hasTrailingComma ? ',' : ''}${separator}${coordinate}: ${value[coordinate]}` });
            }
          }
        }
      } else {
        edits.push({ start: current.initializer.getStart(file), end: current.initializer.end, text: text(value) });
      }
    } else {
      const last = node.properties[node.properties.length - 1];
      const comma = node.properties.hasTrailingComma || !last ? '' : ',';
      const position = last
        ? last.end + (node.properties.hasTrailingComma ? 1 : 0)
        : node.getStart(file) + 1;
      const multiLine = source.slice(node.getStart(file), node.end).includes('\n');
      const indent = indentation(last?.getStart(file) ?? node.getStart(file)) || `${indentation(node.getStart(file))}  `;
      edits.push({ start: position, end: position, text: multiLine
        ? `${comma}${eol}${indent}layout: ${text(value)},`
        : `${comma} layout: ${text(value)}` });
    }
  }
  if (automatic.length) {
    const first = array.elements[0];
    const multiLine = source.slice(array.getStart(file), array.end).includes('\n');
    const indent = first ? indentation(first.getStart(file)) : `${indentation(array.getStart(file))}  `;
    const entries = automatic.map(block => `{ id: ${JSON.stringify(block.id)}, type: "controls", controls: ${JSON.stringify(block.controls)}, layout: ${text(block.layout)} }`);
    const position = first ? first.getStart(file) : array.getStart(file) + 1;
    edits.push({ start: position, end: position, text: multiLine
      ? `${entries.join(`,${eol}${indent}`)},${eol}${indent}`
      : `${entries.join(', ')}${first ? ', ' : ''}` });
  }
  let patched = source;
  for (const edit of edits.sort((a, b) => b.start - a.start)) patched = patched.slice(0, edit.start) + edit.text + patched.slice(edit.end);
  const after = parseInterfaceSource(patched);
  if (after.fatal || !after.page) throw new Error('Layout patch did not read back as a page.');
  for (const [id, value] of Object.entries(layouts)) {
    if (JSON.stringify(after.page.blocks.find(block => block.id === id)?.layout) !== JSON.stringify(value)) {
      throw new Error(`Read-back mismatch for layout of "${id}".`);
    }
  }
  const withoutLayout = (page: typeof before.page) => ({
    filters: page.filters,
    sources: page.sources,
    blocks: page.blocks.map(({ layout: _layout, ...block }) => block),
  });
  if (JSON.stringify(withoutLayout(before.page)) !== JSON.stringify(withoutLayout(after.page))) {
    throw new Error('Layout patch changed other page contents.');
  }
  return patched;
}
