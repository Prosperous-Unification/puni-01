import type ts from 'typescript';
import type { PuniTypescriptCompilerLoader, PuniWorkflowDeclarationsReader } from './contract';
import { assertedValueOf } from './declaration-syntax';
import { PuniDeclaredFunctionRun } from './failures';

function declaredFunction(): never {
  throw new PuniDeclaredFunctionRun();
}

function literalOf(compiler: typeof ts, expression: ts.Expression): unknown {
  const node = assertedValueOf(compiler, expression);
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

function defaultExportOf(compiler: typeof ts, source: ts.SourceFile): ts.Expression | undefined {
  const exported = source.statements.find(
    (statement): statement is ts.ExportAssignment =>
      compiler.isExportAssignment(statement) && statement.isExportEquals !== true,
  );
  if (exported === undefined) return undefined;
  const expression = assertedValueOf(compiler, exported.expression);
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

export function createWorkflowDeclarations({
  typescriptCompiler,
}: {
  readonly typescriptCompiler: PuniTypescriptCompilerLoader;
}): PuniWorkflowDeclarationsReader {
  return {
    read(text) {
      const compiler = typescriptCompiler.load();
      const source = compiler.createSourceFile(
        'workflow.ts',
        text,
        compiler.ScriptTarget.Latest,
        false,
        compiler.ScriptKind.TS,
      );
      const exported = defaultExportOf(compiler, source);
      if (exported === undefined) return undefined;
      const read = literalOf(compiler, exported);
      return typeof read === 'object' ? read : undefined;
    },
  };
}
