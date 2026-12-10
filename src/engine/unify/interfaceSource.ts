import { createRequire } from 'node:module';
import type * as TypeScript from 'typescript';
import type { InterfaceIssue, TuningControl, TuningValue } from '../sidebar/view';
import { normalisePanel, normaliseValue } from './tuning';
import { checkValueFileType } from './valueFiles';

export interface ParsedControl { control: TuningControl; hasDefault: boolean; line: number }
export interface ParsedInterface {
  title?: string;
  description?: string;
  file?: string;
  tool?: string;
  arguments?: Record<string, unknown>;
  controls: ParsedControl[];
  brokenControlIds: string[];
  issues: InterfaceIssue[];
  fatal: boolean;
}

let cachedTypeScript: typeof TypeScript | undefined;

/**
 * The resolver base for `typescript`. esbuild's engine bundle is CJS (has __filename); test bundles are ESM. Some tests
 * load bundles from data: URLs, which createRequire rejects, so those resolve from the working directory instead.
 * Created on first parse, never at module load, so importing this module can't throw.
 */
function resolverBase(): string {
  if (typeof __filename === 'string') {
    return __filename;
  }
  if (import.meta.url.startsWith('file:')) {
    return import.meta.url;
  }
  return `${process.cwd().replace(/\\/g, '/')}/noop.js`;
}

function typescript(): typeof TypeScript {
  if (!cachedTypeScript) {
    const requireFromBase = createRequire(resolverBase());
    cachedTypeScript = requireFromBase('typescript') as typeof TypeScript;
  }
  return cachedTypeScript;
}

function unwrap(node: TypeScript.Expression, ts: typeof TypeScript): TypeScript.Expression {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
}

function parseTree(source: string) {
  const ts = typescript();
  const file = ts.createSourceFile('interface.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const exported = file.statements.find(statement => ts.isExportAssignment(statement) && !statement.isExportEquals) as TypeScript.ExportAssignment | undefined;
  const expression = exported && unwrap(exported.expression, ts);
  const object = expression && ts.isObjectLiteralExpression(expression) ? expression : undefined;
  return { ts, file, object };
}

function propertyName(name: TypeScript.PropertyName, ts: typeof TypeScript): string {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  throw new Error('Computed or unsupported property name');
}

function literal(node: TypeScript.Expression, ts: typeof TypeScript): unknown {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) return -Number(node.operand.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(element => literal(element as TypeScript.Expression, ts));
  if (ts.isObjectLiteralExpression(node)) {
    const result: Record<string, unknown> = {};
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property)) throw new Error('Only literal properties are allowed');
      result[propertyName(property.name, ts)] = literal(property.initializer, ts);
    }
    return result;
  }
  throw new Error('Only literal values are allowed (no calls, variables or spreads)');
}

function properties(node: TypeScript.ObjectLiteralExpression, ts: typeof TypeScript): Map<string, TypeScript.PropertyAssignment> {
  const result = new Map<string, TypeScript.PropertyAssignment>();
  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property)) throw new Error('Only literal properties are allowed');
    result.set(propertyName(property.name, ts), property);
  }
  return result;
}

function fallback(data: Record<string, unknown>): TuningValue {
  if (data.type === 'slider' || data.type === 'number') return typeof data.min === 'number' ? data.min : 0;
  if (data.type === 'checkbox') return false;
  if (data.type === 'dropdown' && Array.isArray(data.options)) {
    const first = data.options[0];
    return typeof first === 'string' ? first : first && typeof first === 'object' && typeof first.value === 'string' ? first.value : '';
  }
  return data.type === 'color' ? '#000000' : '';
}

/** Parse data-only TypeScript, isolating malformed controls from their siblings. */
export function parseInterfaceSource(source: string): ParsedInterface {
  const { ts, file, object } = parseTree(source);
  const result: ParsedInterface = { controls: [], brokenControlIds: [], issues: [], fatal: false };
  const line = (position: number) => file.getLineAndCharacterOfPosition(position).line + 1;
  const issue = (severity: InterfaceIssue['severity'], node: TypeScript.Node, message: string, controlId?: string) => {
    result.issues.push({ severity, line: line(node.getStart(file)), message, ...(controlId ? { controlId } : {}) });
  };
  const diagnostics = file.parseDiagnostics;
  for (const statement of file.statements) {
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) continue;
    if (ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly) continue;
    issue('error', statement, 'Only import type and one default export are allowed.');
  }
  if (!object) {
    result.fatal = true;
    result.issues.push({ severity: 'error', line: 1, message: 'A default-exported object literal is required.' });
  } else {
    const top = new Map<string, TypeScript.PropertyAssignment>();
    for (const property of object.properties) {
      if (!ts.isPropertyAssignment(property)) {
        issue('error', property, 'Only literal properties are allowed.');
        continue;
      }
      try { top.set(propertyName(property.name, ts), property); }
      catch { issue('error', property, 'Unsupported property name.'); }
    }
    for (const property of object.properties) {
      if (ts.isPropertyAssignment(property)) {
        try {
          const key = propertyName(property.name, ts);
          if (!['title', 'description', 'file', 'tool', 'arguments', 'controls'].includes(key)) issue('warning', property, `Unknown interface key "${key}".`);
        } catch { issue('error', property, 'Unsupported property name.'); }
      }
    }
    for (const key of ['title', 'file'] as const) {
      const property = top.get(key);
      try {
        const value = property && literal(property.initializer, ts);
        if (typeof value !== 'string' || !value.trim()) throw new Error(`${key} must be a nonempty literal string.`);
        result[key] = value;
        if (key === 'file') checkValueFileType(value);
      } catch (error) {
        issue('error', property ?? object, (error as Error).message);
        result.fatal = true;
      }
    }
    for (const key of ['description', 'tool', 'arguments'] as const) {
      const property = top.get(key);
      if (!property) continue;
      try {
        const value = literal(property.initializer, ts);
        if (key === 'arguments') {
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('arguments must be an object.');
          result.arguments = value as Record<string, unknown>;
        } else {
          if (typeof value !== 'string') throw new Error(`${key} must be a string.`);
          result[key] = value;
        }
      } catch (error) { issue('error', property, (error as Error).message); }
    }
    const controlsNode = top.get('controls')?.initializer;
    if (!controlsNode || !ts.isArrayLiteralExpression(controlsNode) || !controlsNode.elements.length) issue('error', top.get('controls') ?? object, 'controls must contain 1-24 objects.');
    else {
      const seen = new Set<string>();
      for (const [index, element] of controlsNode.elements.entries()) {
        const node = element;
        let id: string | undefined;
        try {
          if (!ts.isObjectLiteralExpression(node)) throw new Error('Control must be an object literal.');
          const fields = properties(node, ts);
          const idNode = fields.get('id');
          if (idNode) {
            try { const value = literal(idNode.initializer, ts); if (typeof value === 'string') id = value; } catch { /* Invalid id is reported with the control. */ }
          }
          if (index >= 24) throw new Error('Only the first 24 controls are allowed.');
          if (id && seen.has(id)) throw new Error(`Duplicate control id "${id}".`);
          if (id) seen.add(id);
          const syntaxError = diagnostics.find(diagnostic => diagnostic.start !== undefined && diagnostic.start >= node.pos && diagnostic.start < node.end);
          if (syntaxError) {
            const message = ts.flattenDiagnosticMessageText(syntaxError.messageText, ' ');
            throw new Error(`Syntax error on line ${line(syntaxError.start ?? node.pos)}: ${message}`);
          }
          const data: Record<string, unknown> = {};
          for (const [key, field] of fields) {
            if (!['id', 'type', 'label', 'value', 'default', 'description', 'group', 'min', 'max', 'step', 'unit', 'options'].includes(key)) issue('warning', field, `Unknown control key "${key}".`, id);
            else if (key !== 'value' && key !== 'default') data[key] = literal(field.initializer, ts);
          }
          const placeholder = fallback(data);
          const panel = normalisePanel({ title: result.title ?? 'Interface', controls: [{ ...data, value: placeholder }] }, 'interface', result.file ?? 'values.json');
          const control = panel.controls[0];
          const defaultNode = fields.get('default');
          let defaultValue: TuningValue | undefined;
          if (defaultNode) {
            try {
              const raw = literal(defaultNode.initializer, ts);
              const valid = normaliseValue(control, raw);
              if (valid !== raw) throw new Error('Default is outside the valid range or step.');
              defaultValue = valid;
            } catch (error) { issue('warning', defaultNode, `Invalid default: ${(error as Error).message}`, id); }
          }
          const valueNode = fields.get('value');
          if (valueNode) literal(valueNode.initializer, ts);
          try {
            if (!valueNode) throw new Error('Missing value.');
            const raw = literal(valueNode.initializer, ts);
            control.value = normaliseValue(control, raw);
            if (control.value !== raw) issue('warning', valueNode, 'Value was adjusted to its valid range or step.', id);
          } catch (error) {
            control.value = defaultValue ?? normaliseValue(control, placeholder);
            issue('warning', valueNode ?? node, `Invalid value repaired: ${(error as Error).message}`, id);
          }
          control.initial = defaultValue ?? control.value;
          result.controls.push({ control, hasDefault: defaultValue !== undefined, line: line(node.getStart(file)) });
        } catch (error) {
          if (id) result.brokenControlIds.push(id);
          issue('error', node, (error as Error).message, id);
        }
      }
      if (result.controls.length === 0 && controlsNode.elements.length === 0) result.fatal = true;
    }
  }
  let firstLooseSyntaxIssue: InterfaceIssue | undefined;
  for (const diagnostic of diagnostics) {
    const position = diagnostic.start ?? 0;
    const control = object && propertiesSafely(object, ts).get('controls')?.initializer;
    const element = control && ts.isArrayLiteralExpression(control) && control.elements.find(item => item.pos <= position && position < item.end);
    // A syntax error inside a control object was already reported on that control.
    if (element && ts.isObjectLiteralExpression(element)) {
      continue;
    }
    const syntaxIssue: InterfaceIssue = { severity: 'error', line: line(position), message: ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ') };
    if (!firstLooseSyntaxIssue || syntaxIssue.line < firstLooseSyntaxIssue.line) {
      firstLooseSyntaxIssue = syntaxIssue;
    }
    result.issues.push(syntaxIssue);
    if (!element && !object) result.fatal = true;
  }
  result.issues = condenseCascade(result.issues, firstLooseSyntaxIssue);
  return result;
}

/**
 * The parser's error recovery turns one stray token outside a control into a cascade of follow-on errors. Keep every
 * issue up to and including the first such syntax error, plus issues tied to a control; fold the rest into one line so
 * the agent sees the real cause first.
 */
function condenseCascade(issues: InterfaceIssue[], firstLooseSyntaxIssue: InterfaceIssue | undefined): InterfaceIssue[] {
  const sorted = [...issues].sort((a, b) => a.line - b.line);
  if (!firstLooseSyntaxIssue) {
    return sorted;
  }
  const cascadeLine = firstLooseSyntaxIssue.line;
  const kept: InterfaceIssue[] = [firstLooseSyntaxIssue];
  let folded = 0;
  for (const issue of sorted) {
    if (issue === firstLooseSyntaxIssue) {
      continue;
    }
    const isCascade = issue.severity === 'error' && !issue.controlId && issue.line >= cascadeLine;
    if (isCascade) {
      folded += 1;
      continue;
    }
    kept.push(issue);
  }
  if (folded > 0) {
    kept.push({
      severity: 'error',
      line: cascadeLine,
      message: `${folded} more error${folded === 1 ? '' : 's'} after this line, probably caused by the syntax error on line ${cascadeLine}. Fix that first.`,
    });
  }
  // Stable sort keeps the real syntax error ahead of the folded summary on the same line.
  return kept.sort((a, b) => a.line - b.line);
}

function propertiesSafely(node: TypeScript.ObjectLiteralExpression, ts: typeof TypeScript) {
  try { return properties(node, ts); } catch { return new Map<string, TypeScript.PropertyAssignment>(); }
}
function readableId(node: TypeScript.ObjectLiteralExpression, ts: typeof TypeScript): string | undefined {
  const property = propertiesSafely(node, ts).get('id');
  return property && ts.isStringLiteral(property.initializer) ? property.initializer.text : undefined;
}

/** Replace only value initializer spans, preserving all unrelated source bytes. */
export function patchInterfaceValues(source: string, values: Record<string, TuningValue>): string {
  const parsed = parseInterfaceSource(source);
  if (parsed.fatal) throw new Error('Cannot patch a fatal interface definition.');
  const { ts, file, object } = parseTree(source);
  const controlProperty = object && propertiesSafely(object, ts).get('controls');
  const array = controlProperty?.initializer;
  if (!array || !ts.isArrayLiteralExpression(array)) throw new Error('Controls array is missing.');
  const edits: { start: number; end: number; text: string }[] = [];
  for (const [id, value] of Object.entries(values)) {
    const usable = parsed.controls.find(entry => entry.control.id === id);
    if (!usable) throw new Error(`Unknown or broken control "${id}".`);
    const normalised = normaliseValue(usable.control, value);
    if (normalised !== value) throw new Error(`Value for "${id}" is not valid as written.`);
    const node = array.elements.find(element => ts.isObjectLiteralExpression(element) && readableId(element, ts) === id);
    if (!node || !ts.isObjectLiteralExpression(node)) throw new Error(`Control "${id}" cannot be found.`);
    const fields = properties(node, ts);
    const literalText = typeof value === 'string' ? JSON.stringify(value) : String(value);
    const current = fields.get('value');
    if (current) edits.push({ start: current.initializer.getStart(file), end: current.initializer.end, text: literalText });
    else {
      const idProperty = fields.get('id');
      if (!idProperty) throw new Error(`Control "${id}" has no id property.`);
      const end = source.indexOf('\n', idProperty.end);
      if (end < 0 || end >= node.end) throw new Error(`Cannot insert a value after the id of "${id}".`);
      const beginning = source.lastIndexOf('\n', idProperty.getStart(file) - 1) + 1;
      const indent = /^[\t ]*/.exec(source.slice(beginning, idProperty.getStart(file)))?.[0] ?? '';
      const ending = source.includes('\r\n') ? '\r\n' : '\n';
      edits.push({ start: end + 1, end: end + 1, text: `${indent}value: ${literalText},${ending}` });
    }
  }
  let patched = source;
  for (const edit of edits.sort((a, b) => b.start - a.start)) patched = patched.slice(0, edit.start) + edit.text + patched.slice(edit.end);
  const readBack = parseInterfaceSource(patched);
  for (const [id, value] of Object.entries(values)) {
    if (readBack.fatal || readBack.controls.find(entry => entry.control.id === id)?.control.value !== value) throw new Error(`Read-back mismatch for control "${id}".`);
  }
  return patched;
}

/** Editor declarations written beside a project's interface files. */
export function interfaceTypesSource(): string {
  return `/** One project-owned, data-only interface. */
export interface UnifyInterface {
  /** Title displayed in the Interfaces pane. */ title: string;
  /** Optional explanatory text. */ description?: string;
  /** Project-relative generated value file (.json, .luau, .lua, .js, .mjs, .ts, .cjs). */ file: string;
  /** Optional toolpack tool called after changes. */ tool?: string;
  /** Tool arguments; {{id}} inserts a ready literal. */ arguments?: Record<string, unknown>;
  /** One to 24 durable controls. */ controls: UnifyControl[];
}
/** Shared control fields. */
interface BaseControl<T extends string, V> {
  /** Unique identifier and generated value-file key. */ id: string;
  /** Control type. */ type: T;
  /** Visible label. */ label: string;
  /** Current value. */ value: V;
  /** Optional Reset target. */ default?: V;
  /** Help text. */ description?: string;
  /** Heading for grouped controls. */ group?: string;
}
/** Available discriminated control types. */
export type UnifyControl =
  | (BaseControl<'slider', number> & { /** Lower bound. */ min: number; /** Upper bound. */ max: number; /** Tick size. */ step?: number; /** Display suffix. */ unit?: string })
  | (BaseControl<'number', number> & { /** Optional lower bound. */ min?: number; /** Optional upper bound. */ max?: number; /** Increment. */ step?: number; /** Display suffix. */ unit?: string })
  | (BaseControl<'dropdown', string> & { /** Two to fifty choices. */ options: (string | { value: string; label?: string })[] })
  | BaseControl<'checkbox', boolean>
  | BaseControl<'color', string>
  | BaseControl<'text', string>;
`;
}

export const INTERFACE_FORMAT_HELP = `// .unify/interfaces/data-test-mode.ts
import type { UnifyInterface } from "./unify"
export default {
  title: "Data test mode",
  description: "Studio only. Applies from the next playtest.",
  file: "src/Shared/DataService/Data/TestModeSettings.luau",
  controls: [
    { id: "Enabled", type: "checkbox", label: "Test mode", value: true, default: true },
    { id: "Selected", type: "dropdown", label: "Layout", options: ["Unlimited", "Rich"], value: "Unlimited", default: "Unlimited" },
  ],
} satisfies UnifyInterface

Use a lowercase-hyphenated filename inside .unify/interfaces/.
Use only literal values; calls, variables, spreads and computed keys are not executed.
Provide a title, project-relative value file, and 1-24 controls.
Control IDs are unique identifiers; supported types: slider, number, dropdown, checkbox, color, text.
A slider needs min and max; dropdown needs 2-50 options.
Add default to allow Reset; without it Reset leaves the control unchanged.
Supported value file extensions: .json, .luau, .lua, .js, .mjs, .ts, .cjs.
After editing, call read_interfaces to inspect any issues.`;
