import type { PuniSourceOffering } from '@puni-monorepo/shared-checkout';
import type ts from 'typescript';
import { nameOf } from './declaration-syntax';
import type { PuniTypescriptModule } from './declarations';

/** The doc comments that lead `node`, as one text. */
function docOf(compiler: PuniTypescriptModule, file: ts.SourceFile, node: ts.Node): string {
  return (compiler.getLeadingCommentRanges(file.text, node.pos) ?? [])
    .map(({ pos, end }) => file.text.slice(pos, end))
    .filter((raw) => raw.startsWith('/**'))
    .join('\n');
}

/**
 * The tokens of `node` without its comments and without the parts `skip` picks, so that two texts
 * that differ only in layout are the same.
 */
function tokensOf(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  node: ts.Node,
  skip: (part: ts.Node, parent: ts.Node | undefined) => boolean,
): string {
  const tokens: string[] = [];
  const visit = (part: ts.Node, parent: ts.Node | undefined): void => {
    if (skip(part, parent) || compiler.isJSDoc(part)) return;
    const children = part.getChildren(file);
    if (children.length > 0) {
      for (const child of children) visit(child, part);
      return;
    }
    const text = part.getText(file);
    if (text !== '' && text !== ';') tokens.push(text);
  };
  visit(node, undefined);
  return tokens
    .filter((token, at) => {
      const next = tokens[at + 1] ?? '';
      const before = tokens[at - 1] ?? '';
      if (token === ',') return !['}', ')', ']', '>'].includes(next);
      return token !== '|' || !['=', ':', '(', '<'].includes(before);
    })
    .join(' ');
}

/** Whether `member` is one no other file can use. */
function isPrivate(compiler: PuniTypescriptModule, member: ts.Node): boolean {
  if (compiler.canHaveModifiers(member)) {
    const kinds = (compiler.getModifiers(member) ?? []).map(({ kind }) => kind);
    if (kinds.includes(compiler.SyntaxKind.PrivateKeyword)) return true;
  }
  const named: { readonly name?: ts.Node | undefined } = compiler.isClassElement(member)
    ? member
    : {};
  return named.name !== undefined && compiler.isPrivateIdentifier(named.name);
}

/** Whether `part` of a declaration says what it does rather than what its type is. */
function isBehaviour(
  compiler: PuniTypescriptModule,
  part: ts.Node,
  parent: ts.Node | undefined,
): boolean {
  if (compiler.isBlock(part)) return true;
  if (compiler.isClassElement(part) && isPrivate(compiler, part)) return true;
  if (compiler.isClassStaticBlockDeclaration(part)) return true;
  if (parent === undefined) return false;
  // How a function takes a typed parameter apart is its own affair.
  const isPattern = compiler.isObjectBindingPattern(part) || compiler.isArrayBindingPattern(part);
  if (isPattern && compiler.isParameter(parent) && parent.type !== undefined) return true;
  const isInitializer =
    (compiler.isPropertyDeclaration(parent) || compiler.isParameter(parent)) &&
    parent.initializer === part;
  return isInitializer;
}

/** What the type of the variable `declaration` is declared as; empty where nothing declares it. */
function variableSignature(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  { type, initializer }: ts.VariableDeclaration,
): string {
  const skip = (part: ts.Node, parent: ts.Node | undefined) => isBehaviour(compiler, part, parent);
  if (type !== undefined) return tokensOf(compiler, file, type, skip);
  if (
    initializer === undefined ||
    !(compiler.isArrowFunction(initializer) || compiler.isFunctionExpression(initializer))
  ) {
    return '';
  }
  return tokensOf(
    compiler,
    file,
    initializer,
    (part, parent) => skip(part, parent) || part === initializer.body,
  );
}

/**
 * The names `file` exports in a list, each by its own name with the names it is exported as:
 * `export { a, b as c }` gives `a` as `a` and `b` as `c`.
 */
function listedExports(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
): ReadonlyMap<string, readonly string[]> {
  const listed = new Map<string, string[]>();
  for (const statement of file.statements) {
    if (!compiler.isExportDeclaration(statement) || statement.moduleSpecifier !== undefined) {
      continue;
    }
    const { exportClause } = statement;
    if (exportClause === undefined || !compiler.isNamedExports(exportClause)) continue;
    for (const { name, propertyName } of exportClause.elements) {
      const own = nameOf(compiler, propertyName ?? name) ?? '';
      listed.set(own, [...(listed.get(own) ?? []), nameOf(compiler, name) ?? '']);
    }
  }
  return listed;
}

/** The exported declarations of `file`, overloads of one name together. */
function exportedSignatures(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
): readonly PuniSourceOffering[] {
  const listed = listedExports(compiler, file);
  const found = new Map<string, { signature: string; doc: string }>();
  const add = (name: string, signature: string, doc: string) => {
    const earlier = found.get(name);
    found.set(name, {
      signature: [earlier?.signature, signature].filter((part) => part !== undefined).join(' ; '),
      doc: [earlier?.doc, doc].filter((part) => part !== undefined).join('\n'),
    });
  };
  for (const statement of file.statements) {
    const modifiers = compiler.canHaveModifiers(statement)
      ? (compiler.getModifiers(statement) ?? []).map(({ kind }) => kind)
      : [];
    const isExported = modifiers.includes(compiler.SyntaxKind.ExportKeyword);
    const doc = docOf(compiler, file, statement);
    if (compiler.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const name = nameOf(compiler, declaration.name);
        if (name === undefined || !(isExported || listed.has(name))) continue;
        add(name, variableSignature(compiler, file, declaration), doc);
      }
      continue;
    }
    if (!(
      compiler.isFunctionDeclaration(statement) ||
      compiler.isClassDeclaration(statement) ||
      compiler.isInterfaceDeclaration(statement) ||
      compiler.isTypeAliasDeclaration(statement) ||
      compiler.isEnumDeclaration(statement)
    )) {
      continue;
    }
    const name = nameOf(compiler, statement.name) ?? 'default';
    if (!(isExported || listed.has(name))) continue;
    const members: readonly ts.Node[] = 'members' in statement ? [...statement.members] : [];
    // A member without a comment adds nothing to the documentation, so adding one is no doc change.
    const memberDocs = members
      .map((member) => docOf(compiler, file, member))
      .filter((text) => text !== '');
    add(
      name,
      tokensOf(compiler, file, statement, (part, parent) => isBehaviour(compiler, part, parent)),
      [doc, ...memberDocs].join('\n'),
    );
  }
  return [...found].map(([name, { signature, doc }]) => {
    const aliases = (listed.get(name) ?? []).filter((alias) => alias !== name);
    return { name, signature, doc, ...(aliases.length > 0 ? { aliases } : {}) };
  });
}

/** The calls that declare an option, a flag or an argument of a command. */
const declaring = new Set(['option', 'flag', 'argument']);
/** The calls that wrap such a declaration, as its first argument, and change how it is given. */
const wrapping = new Set(['optional', 'withDefault', 'multiple']);

/** The names of what `call` declares: each name that starts with `-`, else its `metavar`. */
function declaredNames(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  call: ts.CallExpression,
): readonly string[] {
  const flags = call.arguments.flatMap((argument) =>
    compiler.isStringLiteral(argument) && argument.text.startsWith('-') ? [argument.text] : [],
  );
  if (flags.length > 0) return flags;
  const metavar = /\bmetavar:\s*['"]([^'"]+)['"]/u.exec(call.getText(file))?.[1];
  return metavar === undefined ? [] : [metavar];
}

/**
 * The options, flags and arguments `nodes` declare with an `option('--name', …)`, `flag(…)` or
 * `argument(…)` call, each with the wrappers around it, such as `optional(…)` or
 * `withDefault(…)`, and each with its descriptions as its documentation. An option or flag is
 * named by its first name, its other names its aliases; an argument by its `metavar`.
 */
function optionSignatures(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  nodes: readonly ts.Node[],
): readonly PuniSourceOffering[] {
  const calleeOf = (node: ts.Node) =>
    compiler.isCallExpression(node) ? node.expression.getText(file) : undefined;
  const wrapped = new Set(
    nodes.flatMap((node) =>
      compiler.isCallExpression(node) && wrapping.has(calleeOf(node) ?? '')
        ? node.arguments.slice(0, 1)
        : [],
    ),
  );
  return nodes.flatMap((node) => {
    if (!compiler.isCallExpression(node) || wrapped.has(node)) return [];
    let inner: ts.Node | undefined = node;
    while (
      inner !== undefined &&
      compiler.isCallExpression(inner) &&
      wrapping.has(calleeOf(inner) ?? '')
    ) {
      inner = inner.arguments[0];
    }
    if (inner === undefined || !compiler.isCallExpression(inner)) return [];
    if (!declaring.has(calleeOf(inner) ?? '')) return [];
    const [name, ...aliases] = declaredNames(compiler, file, inner);
    if (name === undefined) return [];
    const isDescription = (part: ts.Node) =>
      compiler.isPropertyAssignment(part) && nameOf(compiler, part.name) === 'description';
    const described: string[] = [];
    const signature = tokensOf(compiler, file, node, (part) => {
      if (!isDescription(part)) return false;
      described.push(part.getText(file));
      return true;
    });
    return [
      { name, signature, doc: described.join('\n'), ...(aliases.length > 0 ? { aliases } : {}) },
    ];
  });
}

/**
 * What `file`, whose nodes are `nodes`, offers to others: each exported declaration with its
 * declared type, without what it does, and each option, flag and argument of a command.
 */
export function listSignatures(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  nodes: readonly ts.Node[],
): readonly PuniSourceOffering[] {
  return [...exportedSignatures(compiler, file), ...optionSignatures(compiler, file, nodes)];
}
