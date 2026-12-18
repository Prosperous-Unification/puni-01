import { basename, dirname, join } from 'node:path';
import type ts from 'typescript';
import type {
  PuniComponentDocsReader,
  PuniComponentDocsRequirements,
  PuniTypescriptCompilerLoader,
} from './contract';
import { assertedValueOf, modifiersOf } from './declaration-syntax';
import {
  listLocallyExported,
  listTopLevel,
  type PuniDeclaredMember,
  type PuniTypescriptModule,
} from './declarations';
import { findDocComments, listNodes } from './doc-comments';
import {
  PuniComponentExamplesMissing,
  PuniComponentPropsMissing,
  PuniComponentUndocumented,
} from './failures';

const componentWrappers: ReadonlySet<string> = new Set(
  ['memo', 'forwardRef', 'lazy'].flatMap((name) => [name, `React.${name}`]),
);

/** A module read once; `parents` since the parser is not asked to link them. */
interface PuniParsedModule {
  readonly compiler: PuniTypescriptModule;
  readonly file: ts.SourceFile;
  readonly nodes: readonly ts.Node[];
  readonly parents: ReadonlyMap<ts.Node, ts.Node>;
}

function parseModule(compiler: PuniTypescriptModule, path: string, text: string): PuniParsedModule {
  const file = compiler.createSourceFile(
    path,
    text,
    compiler.ScriptTarget.Latest,
    false,
    compiler.ScriptKind.TSX,
  );
  return { compiler, file, ...listNodes(compiler, file) };
}

function listValueImports({ compiler, file }: PuniParsedModule): PuniDeclaredMember[] {
  return file.statements.filter(compiler.isImportDeclaration).flatMap(({ importClause }) => {
    if (
      importClause === undefined ||
      importClause.phaseModifier === compiler.SyntaxKind.TypeKeyword
    ) {
      return [];
    }
    const { name, namedBindings } = importClause;
    const bound =
      namedBindings === undefined
        ? []
        : compiler.isNamespaceImport(namedBindings)
          ? [namedBindings]
          : namedBindings.elements.filter(({ isTypeOnly }) => !isTypeOnly);
    return [
      ...(name === undefined ? [] : [{ name: name.text, node: importClause }]),
      ...bound.map((node) => ({ name: node.name.text, node })),
    ];
  });
}

/** Passed on by `export … from`; what `export *` passes on has no name in this text. */
function listPassedOnValues({ compiler, file }: PuniParsedModule): PuniDeclaredMember[] {
  return file.statements.filter(compiler.isExportDeclaration).flatMap((statement) => {
    const { exportClause, isTypeOnly, moduleSpecifier } = statement;
    if (exportClause === undefined || isTypeOnly || moduleSpecifier === undefined) return [];
    const passedOn = compiler.isNamespaceExport(exportClause)
      ? [exportClause]
      : exportClause.elements.filter((element) => !element.isTypeOnly);
    return passedOn.map((node) => ({ name: node.name.text, node }));
  });
}

/** In source order, under the names importers use, which leaves the default export out. */
function listValueExports(module: PuniParsedModule): PuniDeclaredMember[] {
  const { compiler, file } = module;
  const locallyExported = listLocallyExported(compiler, file, { typeOnly: 'left-out' });
  const declared = listTopLevel(compiler, file)
    .filter(
      ({ node, isGlobal }) =>
        !isGlobal &&
        (compiler.isFunctionDeclaration(node) ||
          compiler.isClassDeclaration(node) ||
          compiler.isVariableDeclaration(node) ||
          compiler.isEnumDeclaration(node)),
    )
    .flatMap(({ name, node, exported }) => [
      ...(exported && !modifiersOf(compiler, node).isDefault ? [{ name, node }] : []),
      ...(locallyExported.get(name) ?? []).map((as) => ({ name: as, node })),
    ]);
  const imported = listValueImports(module).flatMap(({ name, node }) =>
    (locallyExported.get(name) ?? []).map((as) => ({ name: as, node })),
  );
  return [...declared, ...imported, ...listPassedOnValues(module)]
    .filter(({ name }) => name !== 'default')
    .sort((left, right) => left.node.pos - right.node.pos);
}

function isComponent(
  { compiler, file, parents }: PuniParsedModule,
  { name, node }: PuniDeclaredMember,
): boolean {
  if (!/^\p{Lu}[\p{L}\p{N}]*$/u.test(name)) return false;
  if (compiler.isFunctionDeclaration(node) || compiler.isClassDeclaration(node)) return true;
  if (
    !compiler.isVariableDeclaration(node) ||
    !compiler.isIdentifier(node.name) ||
    node.initializer === undefined ||
    ((parents.get(node)?.flags ?? 0) & compiler.NodeFlags.Const) === 0
  ) {
    return false;
  }
  const value = assertedValueOf(compiler, node.initializer);
  return (
    compiler.isArrowFunction(value) ||
    compiler.isFunctionExpression(value) ||
    (compiler.isCallExpression(value) && componentWrappers.has(value.expression.getText(file)))
  );
}

/** By component name; an overloaded function takes the first text its signatures hold. */
function readComponentTexts(module: PuniParsedModule): ReadonlyMap<string, string> {
  const { compiler, file, nodes, parents } = module;
  const texts = new Map(
    findDocComments(compiler, file, nodes).map(({ comment, host }) => [host, comment.text]),
  );
  const docTextOf = (node: ts.Node): string => {
    for (let at: ts.Node | undefined = node; at !== undefined; at = parents.get(at)) {
      const text = texts.get(at) ?? '';
      if (text !== '') return text;
    }
    return '';
  };
  const components = new Map<string, string>();
  for (const value of listValueExports(module)) {
    if (!isComponent(module, value)) continue;
    components.set(value.name, components.get(value.name) || docTextOf(value.node));
  }
  return components;
}

/** Every part of the exported `propsName` declared in parts; none when none is exported in place. */
function listPropsStatements(
  { compiler, file }: PuniParsedModule,
  propsName: string,
): readonly (ts.InterfaceDeclaration | ts.TypeAliasDeclaration)[] {
  return file.statements.filter(
    (statement): statement is ts.InterfaceDeclaration | ts.TypeAliasDeclaration => {
      if (
        !compiler.isInterfaceDeclaration(statement) &&
        !compiler.isTypeAliasDeclaration(statement)
      ) {
        return false;
      }
      const { exported, isDefault } = modifiersOf(compiler, statement);
      return statement.name.text === propsName && exported && !isDefault;
    },
  );
}

/** The first name of `node`, such as React of `React.ReactNode`; undefined for no plain name. */
function firstNameOf(compiler: PuniTypescriptModule, node: ts.Node): string | undefined {
  let at = node;
  while (compiler.isQualifiedName(at) || compiler.isPropertyAccessExpression(at)) {
    at = compiler.isQualifiedName(at) ? at.left : at.expression;
  }
  return compiler.isIdentifier(at) ? at.text : undefined;
}

/** The names `statements` refer to as types, as PuniComponentDoc's propsTypeNames says. */
function listTypeNames(
  compiler: PuniTypescriptModule,
  statements: readonly ts.Node[],
): readonly string[] {
  const referred = new Set<string>();
  const parameters = new Set<string>();
  const visit = (node: ts.Node): void => {
    const target = compiler.isTypeReferenceNode(node)
      ? node.typeName
      : compiler.isTypeQueryNode(node)
        ? node.exprName
        : compiler.isExpressionWithTypeArguments(node)
          ? node.expression
          : undefined;
    const name = target === undefined ? undefined : firstNameOf(compiler, target);
    if (name !== undefined) referred.add(name);
    if (compiler.isTypeParameterDeclaration(node)) parameters.add(node.name.text);
    compiler.forEachChild(node, visit);
  };
  for (const statement of statements) visit(statement);
  return [...referred].filter((name) => !parameters.has(name));
}

/** Parser alone: no program, no type checking and no file but the module and its examples. */
export function createComponentDocs({
  typescriptCompiler,
  fileSystem,
}: PuniComponentDocsRequirements & {
  readonly typescriptCompiler: PuniTypescriptCompilerLoader;
}): PuniComponentDocsReader {
  const readModule = (path: string): PuniParsedModule =>
    parseModule(typescriptCompiler.load(), path, fileSystem.readText(path));

  const readExampleNames = (component: string, examplesPath: string): readonly string[] => {
    const missingBecause = (problem: 'does not exist' | 'exports no example') =>
      new PuniComponentExamplesMissing({ details: { component, examplesPath, problem } });
    if (!fileSystem.exists(examplesPath)) throw missingBecause('does not exist');
    const names = new Set(listValueExports(readModule(examplesPath)).map(({ name }) => name));
    if (names.size === 0) throw missingBecause('exports no example');
    return [...names];
  };

  return {
    componentsOf(modulePath) {
      const module = readModule(modulePath);
      const texts = readComponentTexts(module);
      const propsNames = new Set([...texts.keys()].map((name) => `${name}Props`));
      const declared = new Set(
        listTopLevel(module.compiler, module.file)
          .filter(({ isGlobal, name }) => !isGlobal && !propsNames.has(name))
          .map(({ name }) => name),
      );
      const documented = [...texts].map(([name, docText]) => {
        if (docText === '') {
          throw new PuniComponentUndocumented({ details: { component: name, modulePath } });
        }
        const propsName = `${name}Props`;
        const statements = listPropsStatements(module, propsName);
        const props = statements.map((statement) => statement.getText(module.file)).join('\n');
        if (props === '') {
          throw new PuniComponentPropsMissing({
            details: { component: name, propsName, modulePath },
          });
        }
        const propsTypeNames = listTypeNames(module.compiler, statements);
        const propsLocalTypeNames = propsTypeNames.filter((typeName) => declared.has(typeName));
        return { name, docText, props, propsTypeNames, propsLocalTypeNames };
      });
      const [first] = documented;
      if (first === undefined) return [];
      const examplesPath = join(
        dirname(modulePath),
        `${basename(modulePath, '.tsx')}.examples.tsx`,
      );
      const exampleNames = readExampleNames(first.name, examplesPath);
      return documented.map((component) => ({ ...component, examplesPath, exampleNames }));
    },
  };
}
