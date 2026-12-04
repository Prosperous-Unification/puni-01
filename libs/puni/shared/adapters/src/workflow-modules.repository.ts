import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { WorkflowModules } from '@puni-monorepo/shared-ports';
import type ts from 'typescript';

/** What stands for a function a module's source declares: it was read, never run. */
function declaredFunction(): never {
  throw new Error('this function was read from a workflow module, not run');
}

/** The expression under `expression`'s parentheses, `as`, `satisfies` and `!`. */
function unwrap(compiler: typeof ts, expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    compiler.isParenthesizedExpression(current) ||
    compiler.isAsExpression(current) ||
    compiler.isSatisfiesExpression(current) ||
    compiler.isNonNullExpression(current) ||
    compiler.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/** The value of the literal `expression` as plain data, `undefined` when it is no literal. */
function literalOf(compiler: typeof ts, expression: ts.Expression): unknown {
  const node = unwrap(compiler, expression);
  if (compiler.isStringLiteral(node) || compiler.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (compiler.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === compiler.SyntaxKind.TrueKeyword) return true;
  if (node.kind === compiler.SyntaxKind.FalseKeyword) return false;
  if (compiler.isArrowFunction(node) || compiler.isFunctionExpression(node)) {
    return declaredFunction;
  }
  if (!compiler.isObjectLiteralExpression(node)) return undefined;
  const read: Record<string, unknown> = {};
  for (const property of node.properties) {
    const name =
      property.name !== undefined &&
      (compiler.isIdentifier(property.name) || compiler.isStringLiteral(property.name))
        ? property.name.text
        : undefined;
    if (name === undefined) continue;
    const value = compiler.isPropertyAssignment(property)
      ? literalOf(compiler, property.initializer)
      : compiler.isMethodDeclaration(property)
        ? declaredFunction
        : undefined;
    if (value !== undefined) read[name] = value;
  }
  return read;
}

/** The expression `source` exports by default, through a top-level `const` it names; if any. */
function defaultExportOf(compiler: typeof ts, source: ts.SourceFile): ts.Expression | undefined {
  const exported = source.statements.find(
    (statement): statement is ts.ExportAssignment =>
      compiler.isExportAssignment(statement) && statement.isExportEquals !== true,
  );
  if (exported === undefined) return undefined;
  const expression = unwrap(compiler, exported.expression);
  if (!compiler.isIdentifier(expression)) return expression;
  for (const statement of source.statements) {
    if (!compiler.isVariableStatement(statement)) continue;
    if ((statement.declarationList.flags & compiler.NodeFlags.Const) === 0) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        compiler.isIdentifier(declaration.name) &&
        declaration.name.text === expression.text &&
        declaration.initializer !== undefined
      ) {
        return declaration.initializer;
      }
    }
  }
  return undefined;
}

/**
 * The {@link WorkflowModules} of this runtime. `declared` parses the module's source with the
 * `typescript` package puni depends on, required on first use, and runs nothing of it. `load`
 * runs it: Bun loads a TypeScript module synchronously, and caches it, so a module is loaded
 * once per process.
 */
export function createWorkflowModules(): WorkflowModules {
  const requireHere = createRequire(import.meta.url);
  let compiler: typeof ts | undefined;
  return {
    declared(path) {
      compiler ??= requireHere('typescript') as typeof ts;
      const source = compiler.createSourceFile(
        path,
        readFileSync(path, 'utf8'),
        compiler.ScriptTarget.Latest,
        false,
        compiler.ScriptKind.TS,
      );
      const exported = defaultExportOf(compiler, source);
      if (exported === undefined) return undefined;
      const read = literalOf(compiler, exported);
      return typeof read === 'object' ? read : undefined;
    },
    load(path) {
      const loaded: unknown = import.meta.require(path);
      return typeof loaded === 'object' && loaded !== null && 'default' in loaded
        ? loaded.default
        : undefined;
    },
  };
}
