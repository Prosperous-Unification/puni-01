import type ts from 'typescript';
import type { PuniTypescriptModule } from './declarations';

export function nameOf(
  compiler: PuniTypescriptModule,
  name: ts.Node | undefined,
): string | undefined {
  if (name === undefined) return undefined;
  if (
    compiler.isIdentifier(name) ||
    compiler.isStringLiteral(name) ||
    compiler.isNumericLiteral(name)
  ) {
    return name.text;
  }
  return undefined;
}

export function modifiersOf(
  compiler: PuniTypescriptModule,
  node: ts.Node,
): { readonly exported: boolean; readonly isDefault: boolean } {
  const modifiers = compiler.canHaveModifiers(node) ? (compiler.getModifiers(node) ?? []) : [];
  return {
    exported: modifiers.some(({ kind }) => kind === compiler.SyntaxKind.ExportKeyword),
    isDefault: modifiers.some(({ kind }) => kind === compiler.SyntaxKind.DefaultKeyword),
  };
}

export function bindingNames(compiler: PuniTypescriptModule, name: ts.BindingName): string[] {
  if (compiler.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) =>
    compiler.isOmittedExpression(element) ? [] : bindingNames(compiler, element.name),
  );
}

export function unwrap(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  expression: ts.Expression,
): ts.Expression | ts.TypeNode {
  let inner = expression;
  for (;;) {
    if (compiler.isAsExpression(inner) && inner.type.getText(file) !== 'const') return inner.type;
    if (
      compiler.isParenthesizedExpression(inner) ||
      compiler.isAsExpression(inner) ||
      compiler.isSatisfiesExpression(inner)
    ) {
      inner = inner.expression;
      continue;
    }
    const [argument] = compiler.isCallExpression(inner) ? inner.arguments : [];
    if (
      argument !== undefined &&
      compiler.isCallExpression(inner) &&
      inner.expression.getText(file) === 'Object.freeze'
    ) {
      inner = argument;
      continue;
    }
    return inner;
  }
}

/** The value itself, whatever type is asserted of it; {@link unwrap} stops at the asserted type. */
export function assertedValueOf(
  compiler: PuniTypescriptModule,
  expression: ts.Expression,
): ts.Expression {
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
