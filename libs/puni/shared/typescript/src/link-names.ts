import type ts from 'typescript';
import type { PuniAugmentation } from '@puni-monorepo/shared-checkout';
import type { PuniExpandos } from './expandos';
import { bindingNames, nameOf } from './declaration-syntax';
import {
  type PuniTypescriptModule,
  isGlobalBlock,
  type PuniShapeMembers,
  membersOfMember,
  type PuniTopLevelName,
} from './declarations';

const functionMembers: ReadonlySet<string> = new Set([
  'prototype',
  'name',
  'length',
  'call',
  'apply',
  'bind',
  'toString',
  'arguments',
  'caller',
]);

const objectMembers: ReadonlySet<string> = new Set([
  'constructor',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  'toString',
  'valueOf',
  '__proto__',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

function statementNames(compiler: PuniTypescriptModule, statement: ts.Statement): string[] {
  if (compiler.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap((declaration) =>
      bindingNames(compiler, declaration.name),
    );
  }
  if (
    compiler.isFunctionDeclaration(statement) ||
    compiler.isClassDeclaration(statement) ||
    compiler.isInterfaceDeclaration(statement) ||
    compiler.isTypeAliasDeclaration(statement) ||
    compiler.isEnumDeclaration(statement) ||
    compiler.isImportEqualsDeclaration(statement)
  ) {
    const name = nameOf(compiler, statement.name);
    return name === undefined ? [] : [name];
  }
  if (compiler.isModuleDeclaration(statement)) {
    return compiler.isIdentifier(statement.name) ? [statement.name.text] : [];
  }
  if (compiler.isImportDeclaration(statement)) {
    const clause = statement.importClause;
    if (clause === undefined) return [];
    const bindings = clause.namedBindings;
    const bound =
      bindings === undefined
        ? []
        : compiler.isNamespaceImport(bindings)
          ? [bindings.name.text]
          : bindings.elements.map((element) => element.name.text);
    return [...(clause.name === undefined ? [] : [clause.name.text]), ...bound];
  }
  return [];
}

function blockNames(compiler: PuniTypescriptModule, statements: readonly ts.Statement[]): string[] {
  return statements.flatMap((statement) => statementNames(compiler, statement));
}

function memberNames(
  compiler: PuniTypescriptModule,
  members: readonly ts.NamedDeclaration[],
): string[] {
  return members.flatMap((member) => nameOf(compiler, member.name) ?? []);
}

function typeParameterNames(compiler: PuniTypescriptModule, node: ts.Node): string[] {
  const parameters =
    compiler.isFunctionLike(node) ||
    compiler.isClassLike(node) ||
    compiler.isInterfaceDeclaration(node) ||
    compiler.isTypeAliasDeclaration(node)
      ? node.typeParameters
      : undefined;
  return (parameters ?? []).map((parameter) => parameter.name.text);
}

function parameterProperties(
  compiler: PuniTypescriptModule,
  node: ts.ClassLikeDeclaration,
): string[] {
  return node.members.flatMap((member) =>
    compiler.isConstructorDeclaration(member)
      ? member.parameters.flatMap((parameter) =>
          compiler.canHaveModifiers(parameter) &&
          (compiler.getModifiers(parameter) ?? []).length > 0
            ? bindingNames(compiler, parameter.name)
            : [],
        )
      : [],
  );
}

function loopNames(compiler: PuniTypescriptModule, node: ts.Node): string[] {
  if (
    !compiler.isForStatement(node) &&
    !compiler.isForInStatement(node) &&
    !compiler.isForOfStatement(node)
  ) {
    return [];
  }
  const initializer = node.initializer;
  if (initializer === undefined || !compiler.isVariableDeclarationList(initializer)) return [];
  return initializer.declarations.flatMap((declaration) =>
    bindingNames(compiler, declaration.name),
  );
}

function scopeNames(compiler: PuniTypescriptModule, node: ts.Node): string[] {
  const names = [...typeParameterNames(compiler, node), ...loopNames(compiler, node)];
  if (compiler.isFunctionLike(node)) {
    names.push(...node.parameters.flatMap((parameter) => bindingNames(compiler, parameter.name)));
    if (compiler.isFunctionExpression(node) && node.name !== undefined) names.push(node.name.text);
  }
  if (
    compiler.isBlock(node) ||
    compiler.isModuleBlock(node) ||
    compiler.isCaseClause(node) ||
    compiler.isDefaultClause(node)
  ) {
    names.push(...blockNames(compiler, node.statements));
  }
  if (compiler.isCatchClause(node) && node.variableDeclaration !== undefined) {
    names.push(...bindingNames(compiler, node.variableDeclaration.name));
  }
  if (compiler.isClassLike(node)) {
    names.push(...memberNames(compiler, node.members), ...parameterProperties(compiler, node));
    if (compiler.isClassExpression(node) && node.name !== undefined) names.push(node.name.text);
  }
  if (compiler.isInterfaceDeclaration(node) || compiler.isTypeLiteralNode(node)) {
    names.push(...memberNames(compiler, node.members));
  }
  if (compiler.isObjectLiteralExpression(node)) {
    names.push(...memberNames(compiler, node.properties));
  }
  if (compiler.isEnumDeclaration(node)) names.push(...memberNames(compiler, node.members));
  return names;
}

function unwrapExpression(
  compiler: PuniTypescriptModule,
  expression: ts.Expression,
): ts.Expression {
  let inner = expression;
  while (
    compiler.isParenthesizedExpression(inner) ||
    compiler.isAsExpression(inner) ||
    compiler.isSatisfiesExpression(inner)
  ) {
    inner = inner.expression;
  }
  return inner;
}

function effectiveHosts(compiler: PuniTypescriptModule, host: ts.Node): ts.Node[] {
  const hosts: ts.Node[] = [];
  const add = (node: ts.Node): void => {
    hosts.push(node);
    if (
      (compiler.isVariableDeclaration(node) ||
        compiler.isPropertyDeclaration(node) ||
        compiler.isPropertyAssignment(node)) &&
      node.initializer !== undefined
    ) {
      hosts.push(unwrapExpression(compiler, node.initializer));
    }
    if (compiler.isPropertySignature(node) && node.type !== undefined) hosts.push(node.type);
  };
  add(host);
  if (compiler.isVariableStatement(host)) {
    for (const declaration of host.declarationList.declarations) add(declaration);
  }
  if (
    compiler.isExpressionStatement(host) &&
    compiler.isBinaryExpression(host.expression) &&
    host.expression.operatorToken.kind === compiler.SyntaxKind.EqualsToken
  ) {
    add(unwrapExpression(compiler, host.expression.right));
  }
  if (compiler.isExportAssignment(host)) add(unwrapExpression(compiler, host.expression));
  return hosts;
}

export interface PuniDocCommentLinkContext {
  readonly compiler: PuniTypescriptModule;
  readonly file: ts.SourceFile;
  readonly parents: ReadonlyMap<ts.Node, ts.Node>;
  readonly topNames: ReadonlySet<string>;
  readonly topLevel: readonly PuniTopLevelName[];
  readonly tagged: ReadonlySet<string>;
  readonly templates: ReadonlyMap<ts.Node, readonly string[]>;
  readonly expandos: PuniExpandos;
}

export function isShadowed(
  context: Pick<PuniDocCommentLinkContext, 'compiler' | 'file' | 'parents'>,
  node: ts.Node,
  name: string,
): boolean {
  const { compiler, file, parents } = context;
  for (let at = parents.get(node); at !== undefined && at !== file; at = parents.get(at)) {
    if (scopeNames(compiler, at).includes(name)) return true;
  }
  return false;
}

function inScope(context: PuniDocCommentLinkContext, host: ts.Node, name: string): boolean {
  const { compiler, file, parents } = context;
  const declares = (node: ts.Node): boolean =>
    context.templates.get(node)?.includes(name) === true ||
    scopeNames(compiler, node).includes(name);
  if (effectiveHosts(compiler, host).some(declares)) return true;
  for (
    let node = parents.get(host);
    node !== undefined && node !== file;
    node = parents.get(node)
  ) {
    if (declares(node)) return true;
  }
  return false;
}

function isEnclosingMember(
  context: PuniDocCommentLinkContext,
  host: ts.Node,
  name: string,
): boolean {
  const { compiler, file, parents } = context;
  for (
    let node: ts.Node | undefined = host;
    node !== undefined && node !== file;
    node = parents.get(node)
  ) {
    if (
      compiler.isClassLike(node) ||
      compiler.isInterfaceDeclaration(node) ||
      compiler.isObjectLiteralExpression(node)
    ) {
      return scopeNames(compiler, node).includes(name);
    }
  }
  return false;
}

function closedMembersOf(
  context: PuniDocCommentLinkContext,
  head: string,
): PuniShapeMembers | undefined {
  const parts = context.topLevel.filter(({ name }) => name === head);
  if (parts.length === 0 || parts.some(({ isGlobal: global }) => global)) return undefined;
  if (!parts.every(({ members }) => members.closed)) return undefined;
  return {
    listed: parts.flatMap(({ members }) => members.listed),
    closed: true,
    callable: parts.some(({ members }) => members.callable),
  };
}

function resolvesMembers(
  context: PuniDocCommentLinkContext,
  head: string,
  members: PuniShapeMembers | undefined,
  segments: readonly string[],
): boolean {
  let current = members;
  for (const [index, segment] of segments.entries()) {
    if (current === undefined || !current.closed || segment === '') return true;
    const path = segments.slice(0, index).join('.');
    if (context.expandos.isOpen(head, path)) return true;
    const found = current.listed.filter(({ name }) => name === segment);
    if (found.length === 0) {
      if (context.expandos.added(head, path)?.has(segment) === true) {
        current = { listed: [], closed: true, callable: false };
        continue;
      }
      return objectMembers.has(segment) || (current.callable && functionMembers.has(segment));
    }
    const inner = found.map(({ node }) => membersOfMember(context.compiler, context.file, node));
    current = inner.every(({ closed }) => closed)
      ? {
          listed: inner.flatMap(({ listed }) => listed),
          closed: true,
          callable: inner.some(({ callable }) => callable),
        }
      : undefined;
  }
  return true;
}

export function nameOfTarget(target: string): string {
  return /^[^<([]*/u.exec(target)?.[0] ?? '';
}

export function resolvesInFile(
  context: PuniDocCommentLinkContext,
  host: ts.Node,
  target: string,
): PuniDocCommentLinkVerdict {
  const [head = '', ...segments] = nameOfTarget(target).split(/[.#]/u);
  if (head === 'this') {
    const [member] = segments;
    return member !== undefined && isEnclosingMember(context, host, member)
      ? 'resolved'
      : 'unresolved';
  }
  if (inScope(context, host, head)) return 'resolved';
  if (context.topNames.has(head)) {
    return resolvesMembers(context, head, closedMembersOf(context, head), segments)
      ? 'resolved'
      : 'member-missing';
  }
  return context.tagged.has(head) ? 'resolved' : 'unresolved';
}

export type PuniDocCommentLinkVerdict = 'resolved' | 'member-missing' | 'unresolved';

export function headOf(target: string): string {
  return nameOfTarget(target).split(/[.#]/u)[0] ?? '';
}

export function isJudgedTarget(target: string): boolean {
  if (target.startsWith('import(')) return false;
  return /^[A-Za-z_$][\w$]*(?:[.#][\w$]*)*(?:[<([].*)?$/u.test(target);
}

export function listTopNames(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
): ReadonlySet<string> {
  return new Set([
    ...blockNames(compiler, file.statements),
    ...listAmbientNames(compiler, file, 'module'),
  ]);
}

function ambientNames(
  compiler: PuniTypescriptModule,
  statements: readonly ts.Statement[],
): string[] {
  return statements.flatMap((statement) => statementNames(compiler, statement));
}

/** A module has its own scope; a script declares into the global one. */
export type PuniSourceForm = 'module' | 'script';

export function listAmbientNames(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  form: PuniSourceForm,
): string[] {
  const names: string[] = [];
  for (const statement of file.statements) {
    if (isGlobalBlock(compiler, statement)) {
      names.push(...ambientNames(compiler, statement.body.statements));
      continue;
    }
    if (
      compiler.isModuleDeclaration(statement) &&
      compiler.isStringLiteral(statement.name) &&
      statement.body !== undefined &&
      compiler.isModuleBlock(statement.body)
    ) {
      for (const inner of statement.body.statements) {
        if (isGlobalBlock(compiler, inner)) {
          names.push(...ambientNames(compiler, inner.body.statements));
        }
      }
      continue;
    }
    if (compiler.isNamespaceExportDeclaration(statement)) names.push(statement.name.text);
    else if (form === 'script') names.push(...ambientNames(compiler, [statement]));
  }
  return names;
}

export function usesCommonJs(compiler: PuniTypescriptModule, nodes: readonly ts.Node[]): boolean {
  return nodes.some(
    (node) =>
      (compiler.isCallExpression(node) &&
        compiler.isIdentifier(node.expression) &&
        node.expression.text === 'require') ||
      (compiler.isPropertyAccessExpression(node) &&
        compiler.isIdentifier(node.expression) &&
        ((node.expression.text === 'module' && node.name.text === 'exports') ||
          node.expression.text === 'exports')),
  );
}

export function listAugmentations(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  form: PuniSourceForm,
): PuniAugmentation[] {
  if (form === 'script') return [];
  return file.statements.flatMap((statement) =>
    compiler.isModuleDeclaration(statement) &&
    compiler.isStringLiteral(statement.name) &&
    /^\.\.?\//u.test(statement.name.text) &&
    statement.body !== undefined &&
    compiler.isModuleBlock(statement.body)
      ? blockNames(
          compiler,
          statement.body.statements.filter((inner) => !isGlobalBlock(compiler, inner)),
        ).map((name) => ({ module: statement.name.text, name }))
      : [],
  );
}
