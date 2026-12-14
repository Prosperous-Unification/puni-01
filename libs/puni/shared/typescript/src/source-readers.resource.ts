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
  type PuniSourceForm,
  listAugmentations,
  isShadowed,
  listTopNames,
  resolvesInFile,
  usesCommonJs,
} from './link-names';
import { describeCause, isRangeError } from '@puni-monorepo/shared-failures';

export const typescriptReadersSince = 3;

const languages = [
  { extensions: ['.ts', '.mts', '.cts'], kind: 'TS', isJavaScript: false },
  { extensions: ['.tsx'], kind: 'TSX', isJavaScript: false },
  { extensions: ['.js', '.mjs', '.cjs'], kind: 'JS', isJavaScript: true },
  { extensions: ['.jsx'], kind: 'JSX', isJavaScript: true },
] as const;

function readFile(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  isJavaScript: boolean,
): PuniSourceReading {
  const { nodes, parents } = listNodes(compiler, file);
  const form: PuniSourceForm =
    compiler.isExternalModule(file) || usesCommonJs(compiler, nodes) ? 'module' : 'script';
  const hosted = findDocComments(compiler, file, nodes);
  const docComments = hosted.map(({ comment }) => comment);
  const topLevel = listTopLevel(
    compiler,
    file,
    isJavaScript ? docComments.map(({ text }) => text) : [],
  );
  const templates = new Map<ts.Node, string[]>();
  if (isJavaScript) {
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
    ambient: listAmbientNames(compiler, file, form),
    augmented: listAugmentations(compiler, file, form),
  };
}

function collectGlobals(
  compiler: PuniTypescriptModule,
  texts: readonly string[],
  into: Set<string>,
): void {
  for (const text of texts) {
    const file = compiler.createSourceFile('lib.d.ts', text, compiler.ScriptTarget.Latest, false);
    for (const name of listAmbientNames(
      compiler,
      file,
      compiler.isExternalModule(file) ? 'module' : 'script',
    )) {
      into.add(name);
    }
  }
}

/** Parser alone: no program, no type checking and no other file, the syntax tree dropped once read. */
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
  return languages.map(({ extensions, kind, isJavaScript }) => ({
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
        return readFile(compiler, file, isJavaScript);
      } catch (caught) {
        if (isRangeError(caught)) {
          throw new PuniSourceUnreadable({
            details: {
              reason: `the text nests deeper than the parser can follow: ${describeCause(caught)}`,
            },
            cause: caught,
          });
        }
        const problem = describeCause(caught);
        throw new PuniSourceReaderFailed({
          details: { reader: 'TypeScript', problem },
          cause: caught,
        });
      }
    },
    globals: readGlobals,
  }));
}
