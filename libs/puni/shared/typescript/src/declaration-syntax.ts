import type ts from 'typescript';
import type { PuniTypescriptModule } from './declarations';

/** The text of a declaration's name, or `undefined` for a computed or private one. */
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

/** Whether `node` carries the `export` modifier, and whether it carries `default`. */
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

/** Every identifier a binding name binds, through destructuring. */
export function bindingNames(compiler: PuniTypescriptModule, name: ts.BindingName): string[] {
  if (compiler.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) =>
    compiler.isOmittedExpression(element) ? [] : bindingNames(compiler, element.name),
  );
}

/**
 * What gives `expression` its members: the expression without the parentheses, `as const` and
 * `satisfies` around it, and the argument of an `Object.freeze(…)` call; or the type `T` of an
 * `as T`, whose members the value then has.
 */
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
