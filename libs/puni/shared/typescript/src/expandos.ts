import type ts from 'typescript';
import type { PuniTypescriptModule } from './declarations';

export interface PuniExpandos {
  added(head: string, path: string): ReadonlySet<string> | undefined;
  isOpen(head: string, path: string): boolean;
}

const keyOf = (head: string, path: string): string => `${head}\u0000${path}`;

function readTarget(
  compiler: PuniTypescriptModule,
  target: ts.Expression,
): { readonly root: ts.Expression; readonly segments: string[]; readonly computedAt?: number } {
  const reversed: (string | undefined)[] = [];
  let inner = target;
  while (compiler.isPropertyAccessExpression(inner) || compiler.isElementAccessExpression(inner)) {
    if (compiler.isPropertyAccessExpression(inner)) {
      reversed.push(inner.name.text);
    } else {
      const key = inner.argumentExpression;
      const literal =
        compiler.isStringLiteral(key) ||
        compiler.isNumericLiteral(key) ||
        compiler.isNoSubstitutionTemplateLiteral(key);
      reversed.push(literal ? key.text : undefined);
    }
    inner = inner.expression;
  }
  const written = reversed.reverse();
  const computed = written.indexOf(undefined);
  const segments = (computed === -1 ? written : written.slice(0, computed)).filter(
    (segment): segment is string => segment !== undefined && segment !== 'prototype',
  );
  return computed === -1
    ? { root: inner, segments }
    : { root: inner, segments, computedAt: computed };
}

function thisClass(
  compiler: PuniTypescriptModule,
  node: ts.Node,
  parents: ReadonlyMap<ts.Node, ts.Node>,
): string | undefined {
  for (let at = parents.get(node); at !== undefined; at = parents.get(at)) {
    if (compiler.isClassLike(at)) return at.name?.text;
    if (compiler.isArrowFunction(at)) continue;
    const parent = parents.get(at);
    const ofClass = parent !== undefined && compiler.isClassLike(parent);
    if (compiler.isFunctionLike(at) && !ofClass) return undefined;
  }
  return undefined;
}

export function listExpandos(
  compiler: PuniTypescriptModule,
  nodes: readonly ts.Node[],
  parents: ReadonlyMap<ts.Node, ts.Node>,
  inScope: (node: ts.Node, name: string) => boolean,
): PuniExpandos {
  const added = new Map<string, Set<string>>();
  const open = new Set<string>();
  const record = (
    node: ts.Node,
    target: ts.Expression,
    by: 'assignment' | 'object-assign',
  ): void => {
    const { root, segments, computedAt } = readTarget(compiler, target);
    let head: string | undefined;
    if (root.kind === compiler.SyntaxKind.ThisKeyword) head = thisClass(compiler, node, parents);
    else if (compiler.isIdentifier(root) && !inScope(node, root.text)) head = root.text;
    if (head === undefined) return;
    if (by === 'object-assign' || computedAt !== undefined) {
      open.add(keyOf(head, segments.join('.')));
      return;
    }
    const name = segments.at(-1);
    if (name === undefined) return;
    const key = keyOf(head, segments.slice(0, -1).join('.'));
    added.set(key, new Set([...(added.get(key) ?? []), name]));
  };
  for (const node of nodes) {
    if (
      compiler.isBinaryExpression(node) &&
      node.operatorToken.kind >= compiler.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= compiler.SyntaxKind.LastAssignment &&
      (compiler.isPropertyAccessExpression(node.left) ||
        compiler.isElementAccessExpression(node.left))
    ) {
      record(node, node.left, 'assignment');
    }
    if (
      compiler.isCallExpression(node) &&
      compiler.isPropertyAccessExpression(node.expression) &&
      compiler.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'Object' &&
      node.expression.name.text === 'assign'
    ) {
      const [first] = node.arguments;
      if (first !== undefined) record(node, first, 'object-assign');
    }
  }
  return {
    added: (head, path) => added.get(keyOf(head, path)),
    isOpen: (head, path) => open.has(keyOf(head, path)),
  };
}
