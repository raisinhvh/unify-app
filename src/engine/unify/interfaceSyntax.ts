/** Safe TypeScript syntax helpers shared by definition parsing and literal-preserving patches. */
import { createRequire } from 'node:module';
import type * as TypeScript from 'typescript';

let cachedTypeScript: typeof TypeScript | undefined;

function typescript(): typeof TypeScript {
  if (!cachedTypeScript) {
    let base = `${process.cwd().replace(/\\/g, '/')}/noop.js`;
    if (typeof __filename === 'string') base = __filename;
    else if (import.meta.url.startsWith('file:')) base = import.meta.url;
    cachedTypeScript = createRequire(base)('typescript') as typeof TypeScript;
  }
  return cachedTypeScript;
}

export function unwrap(node: TypeScript.Expression, ts: typeof TypeScript): TypeScript.Expression {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  return node;
}

export function parseTree(source: string) {
  const ts = typescript();
  const file = ts.createSourceFile('interface.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const exported = file.statements.find(statement => ts.isExportAssignment(statement) && !statement.isExportEquals) as TypeScript.ExportAssignment | undefined;
  const expression = exported && unwrap(exported.expression, ts);
  const object = expression && ts.isObjectLiteralExpression(expression) ? expression : undefined;
  return { ts, file, object };
}

export function propertyName(name: TypeScript.PropertyName, ts: typeof TypeScript): string {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
    if (['__proto__', 'constructor', 'prototype'].includes(name.text)) throw new Error('Unsafe property name');
    return name.text;
  }
  throw new Error('Computed or unsupported property name');
}

/** Depth and node budgets prevent hostile definitions from overflowing the stack or blocking the engine. */
export function literal(node: TypeScript.Expression, ts: typeof TypeScript, depth = 0, budget = { left: 20000 }): unknown {
  if (++depth > 40 || --budget.left < 0) throw new Error('Literal is too deeply nested or large.');
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) return -Number(node.operand.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(element => literal(element as TypeScript.Expression, ts, depth, budget));
  if (ts.isObjectLiteralExpression(node)) {
    const result: Record<string, unknown> = {};
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property)) throw new Error('Only literal properties are allowed');
      result[propertyName(property.name, ts)] = literal(property.initializer, ts, depth, budget);
    }
    return result;
  }
  throw new Error('Only literal values are allowed (no calls, variables or spreads)');
}

export function properties(node: TypeScript.ObjectLiteralExpression, ts: typeof TypeScript): Map<string, TypeScript.PropertyAssignment> {
  const result = new Map<string, TypeScript.PropertyAssignment>();
  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property)) throw new Error('Only literal properties are allowed');
    result.set(propertyName(property.name, ts), property);
  }
  return result;
}

export function propertiesSafely(node: TypeScript.ObjectLiteralExpression, ts: typeof TypeScript) {
  try { return properties(node, ts); } catch { return new Map<string, TypeScript.PropertyAssignment>(); }
}

export function readableId(node: TypeScript.ObjectLiteralExpression, ts: typeof TypeScript): string | undefined {
  const property = propertiesSafely(node, ts).get('id');
  return property && ts.isStringLiteral(property.initializer) ? property.initializer.text : undefined;
}
