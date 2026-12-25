/** Read page filters, sources and blocks one item at a time from data-only TypeScript. */
import type * as TypeScript from 'typescript';
import type { InterfaceIssue } from '../sidebar/view';
import { BLOCK_TYPES, CHART_KINDS, isFilterValue, MAX_BLOCKS, MAX_FILTERS, MAX_SOURCES, MIN_REFRESH_MINUTES, PAGE_COLUMNS, VALUE_FORMATS, inputFilters, type InterfacePage, type PageBlock, type PageFilter, type PageSource } from './interfacePage';
import { compileExpression } from './pageExpression';
import { literal, properties, readableId } from './interfaceSyntax';

type Field = TypeScript.PropertyAssignment;
type Fields = Map<string, Field>;
type Owner = { blockId?: string; sourceId?: string; filterId?: string };
type Kind = 'string' | 'number' | 'boolean' | 'expression' | 'strings' | 'input';
type Shape = Record<string, Kind>;
type LocatedError = Error & { node?: TypeScript.Node };
function invalid(message: string, node: TypeScript.Node): never {
  const error: LocatedError = new Error(message);
  error.node = node;
  throw error;
}
const filterId = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const blockId = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const formats: Shape = { format: 'string', digits: 'number', unit: 'string', prefix: 'string' };
const layoutShape: Shape = { x: 'number', y: 'number', w: 'number', h: 'number' };

export function parsePage(
  ts: typeof TypeScript,
  file: TypeScript.SourceFile,
  top: Fields,
  controlIds: string[],
  issues: InterfaceIssue[],
): InterfacePage {
  const at = (node: TypeScript.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const report = (severity: InterfaceIssue['severity'], node: TypeScript.Node, message: string, owner: Owner = {}) => {
    issues.push({ severity, line: at(node), message, ...owner });
  };
  const diagnostics = (file as TypeScript.SourceFile & { parseDiagnostics: readonly TypeScript.Diagnostic[] }).parseDiagnostics;
  const syntax = (node: TypeScript.Node) => diagnostics.find(d => d.start !== undefined && d.start >= node.pos && d.start < node.end
    && !(ts.isObjectLiteralExpression(node) && [...node.properties].some(property => ts.isPropertyAssignment(property)
      && ts.isArrayLiteralExpression(property.initializer) && property.initializer.elements.some(child => child.pos <= d.start! && d.start! < child.end))));
  const fieldsOf = (node: TypeScript.Expression, owner: Owner): Fields => {
    if (!ts.isObjectLiteralExpression(node)) throw new Error('Item must be an object literal.');
    const bad = syntax(node);
    if (bad) throw new Error(`Syntax error: ${ts.flattenDiagnosticMessageText(bad.messageText, ' ')}`);
    return properties(node, ts);
  };
  const read = (fields: Fields, node: TypeScript.Node, shape: Shape, required: string[], owner: Owner = {}): Record<string, any> => {
    const result: Record<string, any> = {};
    for (const key of required) if (!fields.has(key)) throw new Error(`Missing ${key}.`);
    for (const [key, field] of fields) {
      if (!(key in shape)) {
        report('warning', field, `Unknown ${owner.blockId ? 'block' : owner.sourceId ? 'source' : 'filter'} key "${key}".`, owner);
        continue;
      }
      let value: unknown;
      try { value = literal(field.initializer, ts); }
      catch (error) { invalid((error as Error).message, field); }
      const kind = shape[key];
      let valid: boolean;
      if (kind === 'strings') valid = Array.isArray(value) && value.every(item => typeof item === 'string');
      else if (kind === 'input') valid = !!value && typeof value === 'object' && !Array.isArray(value);
      else valid = typeof value === (kind === 'expression' ? 'string' : kind);
      if (!valid) invalid(`${key} must be ${kind === 'expression' ? 'a string expression' : `a ${kind}`}.`, field);
      if (kind === 'expression') {
        try { compileExpression(value as string); }
        catch (error) { invalid(`${key}: ${(error as Error).message}`, field); }
      }
      result[key] = value;
    }
    return result;
  };
  const list = <T>(field: Field | undefined, name: string, max: number, owner: Owner, parse: (node: TypeScript.Expression, index: number) => T): T[] => {
    if (!field) return [];
    const node = field.initializer;
    if (!ts.isArrayLiteralExpression(node)) {
      report('error', field, `${name} must be an array.`, owner);
      return [];
    }
    const result: T[] = [];
    for (const [index, item] of node.elements.entries()) {
      const context = { ...owner };
      if (ts.isObjectLiteralExpression(item)) {
        const id = readableId(item, ts);
        if (id && name === 'filters') context.filterId = id;
        if (id && name === 'data') context.sourceId = id;
        if (id && name === 'blocks') context.blockId = id;
      }
      try {
        if (index >= max) throw new Error(`Only the first ${max} ${name} are allowed.`);
        result.push(parse(item as TypeScript.Expression, index));
      } catch (error) { report('error', (error as LocatedError).node ?? item, (error as Error).message, context); }
    }
    return result;
  };
  const unique = (fields: Fields, node: TypeScript.Node, seen: Set<string>, name: string, pattern = filterId): string => {
    const idNode = fields.get('id');
    const id = idNode && literal(idNode.initializer, ts);
    if (typeof id !== 'string' || !pattern.test(id) || ['__proto__', 'constructor', 'prototype'].includes(id)) {
      throw new Error(`${name} id must be a safe identifier.`);
    }
    if (seen.has(id)) throw new Error(`Duplicate ${name} id "${id}".`);
    seen.add(id);
    return id;
  };
  const layout = (fields: Fields, owner: Owner) => {
    const field = fields.get('layout');
    if (!field) return undefined;
    const parts = fieldsOf(field.initializer, owner);
    const value = read(parts, field, layoutShape, ['x', 'y', 'w'], owner);
    if (![value.x, value.y, value.w, value.h ?? 1].every(Number.isInteger)
      || value.x < 0 || value.y < 0 || value.w < 1 || value.x + value.w > PAGE_COLUMNS || (value.h !== undefined && value.h < 1)) {
      throw new Error('layout needs integer x, y, w and optional h within the 12-column grid.');
    }
    return value;
  };
  const nested = (fields: Fields, fieldName: string, owner: Owner, parse: (fields: Fields, node: TypeScript.Node) => unknown): unknown[] => {
    const field = fields.get(fieldName);
    if (!field) throw new Error(`Missing ${fieldName}.`);
    return list(field, fieldName, 100, owner, node => parse(fieldsOf(node, owner), node));
  };
  const seenFilters = new Set<string>();
  const filters = list<PageFilter>(top.get('filters'), 'filters', MAX_FILTERS, {}, node => {
    const fields = fieldsOf(node, {});
    const id = unique(fields, node, seenFilters, 'Filter');
    const owner = { filterId: id };
    const type = literal(fields.get('type')?.initializer ?? node, ts);
    if (type !== 'dateRange' && type !== 'select') throw new Error('Filter type must be dateRange or select.');
    const value = read(new Map([...fields].filter(([key]) => key !== 'options')), node,
      { id: 'string', type: 'string', label: 'string', value: 'string' }, ['label', 'value'], owner);
    const optionField = fields.get('options');
    if (!optionField) throw new Error('Missing options.');
    if (!ts.isArrayLiteralExpression(optionField.initializer)) throw new Error('options must be an array.');
    const options = list(optionField, 'options', 100, owner, option => {
      if (type === 'dateRange') {
        const days = literal(option, ts);
        if (!Number.isInteger(days) || (days as number) < 1) throw new Error('A date range option must be a positive number of days.');
        return days as number;
      }
      if (ts.isStringLiteral(option)) return { value: option.text, label: option.text };
      const fields = fieldsOf(option, owner);
      return read(fields, option, { value: 'string', label: 'string' }, ['value', 'label'], owner) as { value: string; label: string };
    });
    if (!options.length) throw new Error('A filter needs valid options.');
    const filter = { ...value, type, options } as PageFilter;
    if (!isFilterValue(filter, filter.value)) throw new Error('Filter value must be a valid date range or one of its options.');
    return filter;
  });

  const seenSources = new Set<string>();
  const sources = list<PageSource>(top.get('data'), 'data', MAX_SOURCES, {}, node => {
    const fields = fieldsOf(node, {});
    const id = unique(fields, node, seenSources, 'Source');
    const owner = { sourceId: id };
    if (id === 'filters' || id === 'controls') throw new Error(`Source id "${id}" is reserved.`);
    const type = literal(fields.get('type')?.initializer ?? node, ts);
    if (type === 'workflow') {
      const data = read(fields, node, { id: 'string', type: 'string', label: 'string', workflow: 'string', inputs: 'input', refresh: 'string', every: 'number' }, ['workflow'], owner);
      if (!data.workflow.trim() || (data.refresh && data.refresh !== 'manual' && data.refresh !== 'open')) throw new Error('workflow and refresh must be valid.');
      const input = data.inputs ?? {};
      for (const name of inputFilters(input)) {
        if (!filters.some(filter => filter.id === name)) report('error', fields.get('inputs') ?? node, `No filter "${name}" for this placeholder.`, owner);
      }
      if (data.every !== undefined && data.every < MIN_REFRESH_MINUTES) {
        report('warning', fields.get('every') ?? node, `every was raised to ${MIN_REFRESH_MINUTES} minutes.`, owner);
        data.every = MIN_REFRESH_MINUTES;
      }
      return { ...data, type, inputs: input, refresh: data.refresh ?? 'manual' } as PageSource;
    }
    if (type !== 'table') throw new Error('Source type must be workflow or table.');
    const data = read(new Map([...fields].filter(([key]) => key !== 'columns')), node,
      { id: 'string', type: 'string', label: 'string', file: 'string', path: 'string', where: 'expression' }, ['file'], owner);
    if (!/\.(luau|lua|json)$/i.test(data.file) || !data.file.trim()) throw new Error('Table file must end in .luau, .lua or .json.');
    const columns = fields.has('columns') ? nested(fields, 'columns', owner, (columnFields, columnNode) => {
      const keys: Shape = { id: 'string', field: 'string', formula: 'expression', label: 'string', unit: 'string', min: 'number', max: 'number', step: 'number', digits: 'number', readOnly: 'boolean', group: 'string' };
      const column = read(columnFields, columnNode, keys, ['id', 'label'], owner);
      if (!filterId.test(column.id) || ['__proto__', 'constructor', 'prototype'].includes(column.id)
        || (!!column.field === !!column.formula)) throw new Error('Column needs a safe identifier and exactly one of field or formula.');
      if (column.formula && ['min', 'max', 'step', 'readOnly'].some(key => key in column)) throw new Error('A formula column cannot be edited.');
      return column;
    }) : undefined;
    const seen = new Set<string>();
    const validColumns = columns?.filter(column => {
      const id = (column as { id: string }).id;
      if (seen.has(id)) { report('error', fields.get('columns')!, `Duplicate column id "${id}".`, owner); return false; }
      seen.add(id);
      return true;
    });
    return { ...data, type, path: data.path ?? '', ...(validColumns ? { columns: validColumns } : {}) } as PageSource;
  });

  const seenBlocks = new Set<string>();
  const blocks = list<PageBlock>(top.get('blocks'), 'blocks', MAX_BLOCKS, {}, node => {
    const fields = fieldsOf(node, {});
    const id = unique(fields, node, seenBlocks, 'Block', blockId);
    const owner = { blockId: id };
    const type = literal(fields.get('type')?.initializer ?? node, ts);
    if (!BLOCK_TYPES.includes(type as typeof BLOCK_TYPES[number])) throw new Error('Unknown block type.');
    const base: Shape = { id: 'string', type: 'string', title: 'string' };
    const shapes: Record<string, Shape> = {
      controls: { controls: 'strings' }, text: { text: 'string' }, stats: {},
      chart: { ...formats, chart: 'string', rows: 'expression', x: 'expression', label: 'expression', group: 'expression', sort: 'expression', limit: 'number', stacked: 'boolean', target: 'expression', xLabel: 'string', yLabel: 'string' },
      table: { rows: 'expression', sort: 'expression', limit: 'number' },
      grid: { source: 'string', columns: 'strings', groupBy: 'expression', nameColumn: 'string' }, custom: { file: 'string' },
    };
    const omitted = new Set(['layout', 'items', 'series']);
    if (type !== 'grid') omitted.add('columns');
    const data = read(new Map([...fields].filter(([key]) => !omitted.has(key))), node, { ...base, ...shapes[type as string] },
      ({ text: ['text'], chart: ['chart', 'rows', 'x'], table: ['rows'], grid: ['source'], custom: ['file'] } as Record<string, string[]>)[type as string] ?? [], owner);
    const position = layout(fields, owner);
    if (data.format && !VALUE_FORMATS.includes(data.format)) throw new Error('Unknown number format.');
    if (type === 'chart' && !CHART_KINDS.includes(data.chart)) throw new Error('Unknown chart kind.');
    if (type === 'grid' && !sources.some(source => source.id === data.source && source.type === 'table')) {
      invalid(`Grid source "${data.source}" must name a table source.`, fields.get('source') ?? node);
    }
    if (type === 'controls') {
      for (const name of data.controls ?? []) if (!controlIds.includes(name)) invalid(`Unknown control "${name}".`, fields.get('controls') ?? node);
    }
    if (type === 'chart' || type === 'table') {
      const root = /^([A-Za-z_][A-Za-z0-9_]*)(?:\.|$)/.exec(data.rows)?.[1];
      if (root && !['filters', 'controls', 'row'].includes(root) && !sources.some(source => source.id === root)) {
        invalid(`Rows refer to unknown source "${root}".`, fields.get('rows') ?? node);
      }
    }
    if (type === 'custom' && !/^[A-Za-z0-9][A-Za-z0-9_-]*\.html$/.test(data.file)) {
      throw new Error('Custom file must be a plain HTML filename beside this definition.');
    }
    if (type === 'stats' || type === 'chart' || type === 'table') {
      let fieldName = 'columns';
      if (type === 'stats') fieldName = 'items';
      if (type === 'chart') fieldName = 'series';
      let shape: Shape = { ...formats, label: 'string', value: 'expression', bar: 'boolean' };
      if (type === 'stats') shape = { ...formats, label: 'string', value: 'expression', delta: 'expression', goodWhen: 'string', trend: 'expression' };
      if (type === 'chart') shape = { label: 'string', y: 'expression' };
      data[fieldName] = nested(fields, fieldName, owner, (child, childNode) => {
        const value = read(child, childNode, shape, type === 'chart' ? ['label', 'y'] : ['label', 'value'], owner);
        if (value.format && !VALUE_FORMATS.includes(value.format)) throw new Error('Unknown number format.');
        if (value.goodWhen && !['up', 'down'].includes(value.goodWhen)) throw new Error('goodWhen must be up or down.');
        return value;
      });
    }
    return { ...data, type, ...(position ? { layout: position } : {}) } as PageBlock;
  });
  const explicit = new Set(blocks.filter(block => block.type === 'controls').flatMap(block => block.controls ?? []));
  for (const block of blocks) {
    if (block.type === 'controls' && !block.controls) block.controls = controlIds.filter(id => !explicit.has(id));
  }
  const shown = new Set(blocks.filter(block => block.type === 'controls').flatMap(block => block.controls ?? []));
  const remaining = controlIds.filter(id => !shown.has(id));
  if (remaining.length) {
    let id = 'controls';
    for (let number = 2; seenBlocks.has(id); number++) id = `controls${number}`;
    blocks.unshift({ id, type: 'controls', controls: remaining });
  }
  return { filters, sources, blocks };
}
