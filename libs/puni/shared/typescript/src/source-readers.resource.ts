import {
  type PuniInstalledGlobals,
  type PuniSourceReader,
  PuniSourceReaderFailed,
  type PuniSourceReading,
  PuniSourceUnreadable,
} from '@puni-monorepo/shared-checkout';
import type ts from 'typescript';
import type { PuniTypescriptCompilerLoader } from './contract';
import {
  type PuniTypescriptModule,
  declarationsOf,
  listReexports,
  listTopLevel,
} from './declarations';
import { findDocComments, listLinkTags, listNodes } from './doc-comments';
import { listExpandos } from './expandos';
import { listTemplateNames } from './jsdoc-tags';
import { listSignatures } from './signatures';
import {
  headOf,
  isJudgedTarget,
  listAmbientNames,
  listAugmentations,
  isShadowed,
  listTopNames,
  resolvesInFile,
  usesCommonJs,
} from './link-names';

/** The rules epoch from which the TypeScript and JavaScript readers are read. */
export const typescriptReadersSince = 3;

/** The extensions the compiler parses alike, the script kind it parses them as, and whether it is JavaScript. */
const languages = [
  { extensions: ['.ts', '.mts', '.cts'], kind: 'TS', javascript: false },
  { extensions: ['.tsx'], kind: 'TSX', javascript: false },
  { extensions: ['.js', '.mjs', '.cjs'], kind: 'JS', javascript: true },
  { extensions: ['.jsx'], kind: 'JSX', javascript: true },
] as const;

/** Everything a reader reads in the parsed `file`, in one walk of its nodes. */
function readFile(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  javascript: boolean,
): PuniSourceReading {
  const { nodes, parents } = listNodes(compiler, file);
  const isModule = compiler.isExternalModule(file) || usesCommonJs(compiler, nodes);
  const hosted = findDocComments(compiler, file, nodes);
  const docComments = hosted.map(({ comment }) => comment);
  const topLevel = listTopLevel(
    compiler,
    file,
    docComments.map(({ text }) => text),
    javascript,
  );
  const templates = new Map<ts.Node, string[]>();
  if (javascript) {
    for (const { comment, host } of hosted) {
      const names = listTemplateNames(comment.text);
      if (names.length > 0) templates.set(host, [...(templates.get(host) ?? []), ...names]);
    }
  }
  const context = {
    compiler,
    file,
    parents,
    topNames: listTopNames(compiler, file),
    topLevel,
    tagged: new Set(topLevel.filter(({ node }) => node === file).map(({ name }) => name)),
    templates,
    expandos: listExpandos(compiler, nodes, parents, (node, name) =>
      isShadowed({ compiler, file, parents }, node, name),
    ),
  };
  return {
    declarations: declarationsOf(compiler, file, topLevel),
    reexports: listReexports(compiler, file),
    signatures: listSignatures(compiler, file, nodes),
    docComments,
    links: hosted.flatMap(({ comment: { line, text }, host }) =>
      listLinkTags(text)
        .filter(({ target }) => isJudgedTarget(target))
        .map(({ target, offset }) => {
          const verdict = resolvesInFile(context, host, target);
          return {
            target,
            line: line + offset,
            head: headOf(target),
            resolved: verdict === 'resolved',
            memberMissing: verdict === 'member-missing',
          };
        }),
    ),
    ambient: listAmbientNames(compiler, file, isModule),
    augmented: listAugmentations(compiler, file, isModule),
  };
}

/** The names `texts`, declaration files, declare for every file, each parsed as a script would be. */
function collectGlobals(
  compiler: PuniTypescriptModule,
  texts: readonly string[],
  into: Set<string>,
): void {
  for (const text of texts) {
    const file = compiler.createSourceFile('lib.d.ts', text, compiler.ScriptTarget.Latest, false);
    for (const name of listAmbientNames(compiler, file, compiler.isExternalModule(file))) {
      into.add(name);
    }
  }
}

/**
 * The {@link PuniSourceReader}s of TypeScript and JavaScript, read from rules epoch
 * {@link typescriptReadersSince}, one per way the compiler parses a file (TypeScript, TSX,
 * JavaScript, JSX), each reading a text in one pass of the compiler's parser alone: no program,
 * no type checking and no other file, the syntax tree dropped once read. A text the parser
 * cannot follow, as one nested past the stack, is `PuniSourceUnreadable`; any other failure of a
 * reading is the reader's own, `PuniSourceReaderFailed`. The compiler is loaded on the first
 * reading, a compiler that cannot be loaded being `PuniSourceReaderUnusable`. The globals of a repository are the names the global declarations puni installs
 * declare for every file (see `PuniTypescriptCompilerLoader.globalDeclarationTexts`), with `globalThis`,
 * which the compiler knows without declaring it, and those the repository installs (see
 * `PuniTypescriptCompilerLoader.repositoryDeclarations`), read once for all the readers.
 */
export function createTypescriptSourceReaders({
  typescriptCompiler,
}: {
  typescriptCompiler: PuniTypescriptCompilerLoader;
}): readonly PuniSourceReader[] {
  let installed: ReadonlySet<string> | undefined;
  const byRoot = new Map<string, PuniInstalledGlobals>();
  const readGlobals = (root: string): PuniInstalledGlobals => {
    const known = byRoot.get(root);
    if (known !== undefined) return known;
    const compiler = typescriptCompiler.load();
    if (installed === undefined) {
      const names = new Set<string>(['globalThis']);
      collectGlobals(compiler, typescriptCompiler.globalDeclarationTexts(), names);
      installed = names;
    }
    const repository = typescriptCompiler.repositoryDeclarations(root);
    const names = new Set(installed);
    collectGlobals(compiler, repository.texts, names);
    const globals = { names, missing: repository.missing };
    byRoot.set(root, globals);
    return globals;
  };
  return languages.map(({ extensions, kind, javascript }) => ({
    extensions,
    since: typescriptReadersSince,
    read(text) {
      const compiler = typescriptCompiler.load();
      try {
        const file = compiler.createSourceFile(
          `source${extensions[0]}`,
          text,
          compiler.ScriptTarget.Latest,
          false,
          compiler.ScriptKind[kind],
        );
        return readFile(compiler, file, javascript);
      } catch (caught) {
        if (caught instanceof RangeError) {
          throw new PuniSourceUnreadable({
            details: {
              reason: `the text nests deeper than the parser can follow: ${caught.message}`,
            },
            cause: caught,
          });
        }
        const problem = caught instanceof Error ? caught.message : String(caught);
        throw new PuniSourceReaderFailed({
          details: { reader: 'TypeScript', problem },
          cause: caught,
        });
      }
    },
    globals: readGlobals,
  }));
}
