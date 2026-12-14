import type { PuniSourceDeclaration } from '@puni-monorepo/shared-checkout';
import type ts from 'typescript';
import { bindingNames, modifiersOf, nameOf, unwrap } from './declaration-syntax';
import { inherit } from './inheritance';
import { listImportNames, listTypedefs } from './jsdoc-tags';

export type PuniTypescriptModule = typeof ts;

export interface PuniDeclaredMember {
  readonly name: string;
  readonly node: ts.Node;
}

export interface PuniShapeMembers {
  readonly listed: readonly PuniDeclaredMember[];
  /** False when the shape has members no one text lists: inherited, spread or of an unknown type. */
  readonly closed: boolean;
  readonly callable: boolean;
}

const unknownMembers: PuniShapeMembers = { listed: [], closed: false, callable: false };

function named(
  compiler: PuniTypescriptModule,
  nodes: readonly ts.NamedDeclaration[],
): PuniDeclaredMember[] {
  return nodes.flatMap((node) => {
    const name = nameOf(compiler, node.name);
    return name === undefined ? [] : [{ name, node }];
  });
}

function declarationOf(
  compiler: PuniTypescriptModule,
  statement: ts.Statement,
): ts.NamedDeclaration | undefined {
  return compiler.isFunctionDeclaration(statement) ||
    compiler.isClassDeclaration(statement) ||
    compiler.isInterfaceDeclaration(statement) ||
    compiler.isTypeAliasDeclaration(statement) ||
    compiler.isEnumDeclaration(statement) ||
    compiler.isModuleDeclaration(statement) ||
    compiler.isImportEqualsDeclaration(statement)
    ? statement
    : undefined;
}

export interface PuniOwnShapeMembers extends PuniShapeMembers {
  readonly bases: readonly (string | undefined)[];
}

function baseNames(
  compiler: PuniTypescriptModule,
  clauses: ts.NodeArray<ts.HeritageClause> | undefined,
): (string | undefined)[] {
  return (clauses ?? [])
    .filter(({ token }) => token === compiler.SyntaxKind.ExtendsKeyword)
    .flatMap(({ types }) =>
      types.map(({ expression }) =>
        compiler.isIdentifier(expression) ? expression.text : undefined,
      ),
    );
}

function classMembers(
  compiler: PuniTypescriptModule,
  node: ts.ClassLikeDeclaration,
): PuniOwnShapeMembers {
  const parameters = node.members
    .filter(compiler.isConstructorDeclaration)
    .flatMap((constructor) =>
      constructor.parameters.filter(
        (parameter) =>
          compiler.canHaveModifiers(parameter) &&
          (compiler.getModifiers(parameter) ?? []).length > 0,
      ),
    );
  return {
    listed: [...named(compiler, node.members), ...named(compiler, parameters)],
    closed: true,
    callable: true,
    bases: baseNames(compiler, node.heritageClauses),
  };
}

function typeMembers(compiler: PuniTypescriptModule, type: ts.TypeNode): PuniOwnShapeMembers {
  if (compiler.isTypeLiteralNode(type)) {
    return { listed: named(compiler, type.members), closed: true, callable: false, bases: [] };
  }
  if (compiler.isUnionTypeNode(type) || compiler.isIntersectionTypeNode(type)) {
    const parts = type.types.map((part) => typeMembers(compiler, part));
    return {
      listed: parts.flatMap(({ listed }) => listed),
      closed: parts.every(({ closed }) => closed),
      callable: false,
      bases: parts.flatMap(({ bases }) => bases),
    };
  }
  if (
    compiler.isTypeReferenceNode(type) &&
    type.typeArguments === undefined &&
    compiler.isIdentifier(type.typeName)
  ) {
    return { listed: [], closed: true, callable: false, bases: [type.typeName.text] };
  }
  return { ...unknownMembers, bases: [] };
}

function withoutBases({ bases, ...members }: PuniOwnShapeMembers): PuniShapeMembers {
  return bases.length === 0 ? members : { ...members, closed: false };
}

function namespaceMembers(
  compiler: PuniTypescriptModule,
  node: ts.ModuleDeclaration,
): PuniShapeMembers {
  const body = node.body;
  if (body === undefined || !compiler.isModuleBlock(body)) return unknownMembers;
  const listed = body.statements.flatMap((statement): PuniDeclaredMember[] => {
    if (!modifiersOf(compiler, statement).exported) return [];
    if (compiler.isVariableStatement(statement)) {
      return statement.declarationList.declarations.flatMap((declaration) =>
        bindingNames(compiler, declaration.name).map((name) => ({ name, node: declaration })),
      );
    }
    const declaration = declarationOf(compiler, statement);
    return declaration === undefined ? [] : named(compiler, [declaration]);
  });
  return { listed, closed: true, callable: false };
}

function ownMembersOf(compiler: PuniTypescriptModule, node: ts.Node): PuniOwnShapeMembers {
  if (compiler.isTypeNode(node)) return typeMembers(compiler, node);
  if (compiler.isClassDeclaration(node) || compiler.isClassExpression(node)) {
    return classMembers(compiler, node);
  }
  if (compiler.isInterfaceDeclaration(node)) {
    return {
      listed: named(compiler, node.members),
      closed: true,
      callable: false,
      bases: baseNames(compiler, node.heritageClauses),
    };
  }
  const plain = (members: PuniShapeMembers): PuniOwnShapeMembers => ({ ...members, bases: [] });
  if (compiler.isEnumDeclaration(node)) {
    return plain({ listed: named(compiler, node.members), closed: true, callable: false });
  }
  if (compiler.isTypeAliasDeclaration(node)) return typeMembers(compiler, node.type);
  if (compiler.isModuleDeclaration(node)) return plain(namespaceMembers(compiler, node));
  if (compiler.isObjectLiteralExpression(node)) {
    return plain({
      listed: named(compiler, node.properties),
      closed: !node.properties.some(compiler.isSpreadAssignment),
      callable: false,
    });
  }
  if (compiler.isFunctionLike(node)) return plain({ listed: [], closed: true, callable: true });
  return plain(unknownMembers);
}

export function membersOfMember(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  node: ts.Node,
): PuniShapeMembers {
  if (
    compiler.isPropertySignature(node) ||
    compiler.isPropertyDeclaration(node) ||
    compiler.isVariableDeclaration(node)
  ) {
    if (node.type !== undefined) return withoutBases(typeMembers(compiler, node.type));
    const initializer = compiler.isPropertySignature(node) ? undefined : node.initializer;
    return initializer === undefined
      ? unknownMembers
      : membersOfMember(compiler, file, unwrap(compiler, file, initializer));
  }
  if (compiler.isPropertyAssignment(node)) {
    return membersOfMember(compiler, file, unwrap(compiler, file, node.initializer));
  }
  if (compiler.isTypeNode(node)) return withoutBases(typeMembers(compiler, node));
  if (
    compiler.isClassDeclaration(node) ||
    compiler.isClassExpression(node) ||
    compiler.isInterfaceDeclaration(node) ||
    compiler.isEnumDeclaration(node) ||
    compiler.isTypeAliasDeclaration(node) ||
    compiler.isModuleDeclaration(node) ||
    compiler.isObjectLiteralExpression(node) ||
    compiler.isFunctionLike(node)
  ) {
    return withoutBases(ownMembersOf(compiler, node));
  }
  return unknownMembers;
}

export interface PuniTopLevelName {
  readonly name: string;
  readonly node: ts.Node;
  readonly members: PuniShapeMembers;
  readonly exported: boolean;
  readonly isGlobal: boolean;
}

export type PuniTopLevelNameBeforeInheritance = Omit<PuniTopLevelName, 'members'> & {
  readonly own: PuniOwnShapeMembers;
};

function commonJsExports(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  statement: ts.Statement,
): string[] {
  if (!compiler.isExpressionStatement(statement)) return [];
  const assignment = statement.expression;
  if (
    !compiler.isBinaryExpression(assignment) ||
    assignment.operatorToken.kind !== compiler.SyntaxKind.EqualsToken
  ) {
    return [];
  }
  if (assignment.left.getText(file) === 'module.exports') {
    const right = unwrap(compiler, file, assignment.right);
    return compiler.isObjectLiteralExpression(right)
      ? named(compiler, right.properties).map(({ name }) => name)
      : [];
  }
  if (!compiler.isPropertyAccessExpression(assignment.left)) return [];
  const owner = assignment.left.expression.getText(file);
  return owner === 'exports' || owner === 'module.exports' ? [assignment.left.name.text] : [];
}

export function isGlobalBlock(
  compiler: PuniTypescriptModule,
  statement: ts.Statement,
): statement is ts.ModuleDeclaration & { readonly body: ts.ModuleBlock } {
  return (
    compiler.isModuleDeclaration(statement) &&
    (statement.flags & compiler.NodeFlags.GlobalAugmentation) !== 0 &&
    statement.body !== undefined &&
    compiler.isModuleBlock(statement.body)
  );
}

function listStatements(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
): { readonly statement: ts.Statement; readonly global: boolean }[] {
  return file.statements.flatMap(
    (statement): { readonly statement: ts.Statement; readonly global: boolean }[] =>
      isGlobalBlock(compiler, statement)
        ? statement.body.statements.map((inner) => ({ statement: inner, global: true }))
        : [{ statement, global: false }],
  );
}

/** `declaringDocs`: the JSDoc texts whose tags declare names, which only those of JavaScript do. */
export function listTopLevel(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  declaringDocs: readonly string[] = [],
): PuniTopLevelName[] {
  const raw: PuniTopLevelNameBeforeInheritance[] = [];
  const unknown: PuniOwnShapeMembers = { ...unknownMembers, bases: [] };
  for (const { statement, global } of listStatements(compiler, file)) {
    const { exported, isDefault } = modifiersOf(compiler, statement);
    if (compiler.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const { initializer, type } = declaration;
        const own =
          type !== undefined
            ? ownMembersOf(compiler, type)
            : initializer === undefined
              ? unknown
              : ownMembersOf(compiler, unwrap(compiler, file, initializer));
        for (const name of bindingNames(compiler, declaration.name)) {
          raw.push({ name, node: declaration, own, exported, isGlobal: global });
        }
      }
      continue;
    }
    for (const name of commonJsExports(compiler, file, statement)) {
      raw.push({ name, node: statement, own: unknown, exported: true, isGlobal: global });
    }
    const declaration = declarationOf(compiler, statement);
    if (declaration === undefined) continue;
    const own = ownMembersOf(compiler, statement);
    const name = nameOf(compiler, declaration.name);
    if (name !== undefined) raw.push({ name, node: statement, own, exported, isGlobal: global });
    if (isDefault)
      raw.push({ name: 'default', node: statement, own, exported: true, isGlobal: global });
  }
  for (const name of declaringDocs.flatMap((text) => [
    ...listTypedefs(text),
    ...listImportNames(text),
  ])) {
    raw.push({ name, node: file, own: unknown, exported: true, isGlobal: false });
  }
  return inherit(raw);
}

/** The names `export { local as name }` gives each local name; one passed on from another module is left out. */
export function listLocallyExported(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  { typeOnly = 'counted' }: { readonly typeOnly?: 'counted' | 'left-out' } = {},
): Map<string, string[]> {
  const names = new Map<string, string[]>();
  for (const statement of file.statements) {
    if (!compiler.isExportDeclaration(statement) || statement.moduleSpecifier !== undefined) {
      continue;
    }
    const clause = statement.exportClause;
    if (clause === undefined || !compiler.isNamedExports(clause)) continue;
    for (const element of clause.elements) {
      if (typeOnly === 'left-out' && (statement.isTypeOnly || element.isTypeOnly)) continue;
      const local = (element.propertyName ?? element.name).text;
      names.set(local, [...(names.get(local) ?? []), element.name.text]);
    }
  }
  return names;
}

function rangeOf(node: ts.Node, file: ts.SourceFile): PuniSourceDeclaration['range'] {
  return { start: node.getStart(file), end: node.getEnd() };
}

export function declarationsOf(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  topLevel: readonly PuniTopLevelName[],
): PuniSourceDeclaration[] {
  const declared: PuniSourceDeclaration[] = [];
  const locallyExported = listLocallyExported(compiler, file);
  const add = (
    name: string,
    node: ts.Node,
    { exported, reexported = false }: { readonly exported: boolean; readonly reexported?: boolean },
  ): void => {
    declared.push({ name, exported, reexported, range: rangeOf(node, file) });
  };
  for (const { name, node, members, exported } of topLevel) {
    const names = [...(exported ? [name] : []), ...(locallyExported.get(name) ?? [])];
    add(name, node, { exported: names.length > 0 });
    for (const as of names) {
      for (const member of members.listed)
        add(`${as}.${member.name}`, member.node, { exported: true });
    }
  }
  for (const statement of file.statements) {
    if (compiler.isExportAssignment(statement) && statement.isExportEquals !== true) {
      add('default', statement, { exported: true });
    }
    if (!compiler.isExportDeclaration(statement)) continue;
    const clause = statement.exportClause;
    if (clause === undefined) continue;
    const passedOn = statement.moduleSpecifier !== undefined;
    if (compiler.isNamespaceExport(clause)) {
      add(clause.name.text, clause, { exported: true, reexported: passedOn });
      continue;
    }
    for (const element of clause.elements)
      add(element.name.text, element, { exported: true, reexported: passedOn });
  }
  return declared;
}

export function listReexports(compiler: PuniTypescriptModule, file: ts.SourceFile): string[] {
  return file.statements.flatMap((statement) =>
    compiler.isExportDeclaration(statement) &&
    statement.exportClause === undefined &&
    statement.moduleSpecifier !== undefined &&
    compiler.isStringLiteral(statement.moduleSpecifier)
      ? [statement.moduleSpecifier.text]
      : [],
  );
}
