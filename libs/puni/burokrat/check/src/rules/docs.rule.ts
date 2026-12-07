import type { PuniCommandBrief } from '@puni-monorepo/shared-command';
import { posix } from 'node:path';
import {
  isRecord,
  projectNameOf,
  parseJson,
  readMarkdown,
  readProjectFiles,
  repositoryScope,
} from '@puni-monorepo/shared-checkout';
import {
  type PuniRuleBreach,
  reachesReference,
  type PuniRepositoryRule,
  type PuniRuleReading,
} from '../finding';
import {
  type PuniDocSelection,
  listCode,
  listInlineCode,
  readPathReference,
  selectsDocumentation,
} from '../docs';
import { isGeneratedFile, readAttributes } from '../generated-files';
import { readSourceFile } from '../source-files';
import { listReadAnchors, readAsBefore } from '../links';
import { findMissingAnchor } from './links.rule';

export interface PuniDocCode {
  readonly path: string;
  readonly inComment: boolean;
  readonly spans: readonly PuniCodePiece[];
  readonly blocks: readonly PuniCodePiece[];
}

export interface PuniCodePiece {
  readonly code: string;
  readonly line?: number;
}

function placeIn({ line }: PuniCodePiece): string {
  return line === undefined ? '' : `line ${String(line)} `;
}

function listDocumentationFiles(
  { files, scope }: PuniRuleReading,
  selection: PuniDocSelection,
): string[] {
  return files.listVisible(scope).filter((path) => selectsDocumentation(files, path, selection));
}

function listEarlierDocumentationCode(reading: PuniRuleReading): PuniDocCode[] {
  return listDocumentationFiles(reading, 'path').map((path) => {
    const text = reading.files.readText(path);
    const spans = listInlineCode(text).map((code) => ({ code }));
    const blocks = listCode(text)
      .slice(spans.length)
      .map((code) => ({ code }));
    return { path, inComment: false, spans, blocks };
  });
}

function readCode(text: string, shift: number | undefined) {
  const markdown = readMarkdown(text, readAsBefore);
  const at = (line: number) => (shift === undefined ? {} : { line: line + shift });
  return {
    spans: markdown.spans.map(({ code, line }) => ({ code, ...at(line) })),
    blocks: markdown.codeLines.map(({ text: code, line }) => ({ code, ...at(line) })),
  };
}

export function listCommentedFiles(reading: PuniRuleReading): string[] {
  const attributes = readAttributes(reading.files);
  return reading.files
    .listVisible(reading.scope)
    .filter(
      (path) => !isGeneratedFile(attributes, path) && readSourceFile(reading, path) !== undefined,
    );
}

function listEveryDocCode(reading: PuniRuleReading, selection: PuniDocSelection): PuniDocCode[] {
  const documentation = listDocumentationFiles(reading, selection).map((path) => ({
    path,
    inComment: false,
    ...readCode(reading.files.readText(path), undefined),
  }));
  const comments = listCommentedFiles(reading).flatMap((path) =>
    (readSourceFile(reading, path)?.docComments ?? []).map(({ line, text }) => ({
      path,
      inComment: true,
      ...readCode(text, line - 1),
    })),
  );
  return [...documentation, ...comments];
}

function placeToken(
  files: PuniRuleReading['files'],
  doc: PuniDocCode,
  path: string,
): string | undefined {
  if (!doc.inComment) return path;
  if (files.isShown(posix.join(posix.dirname(doc.path), path))) return undefined;
  const [first = ''] = path.split('/');
  return files.isShown(first) ? path : undefined;
}

function judgePaths(
  reading: PuniRuleReading,
  docs: readonly PuniDocCode[],
  anchors?: (text: string) => ReadonlySet<string>,
): PuniRuleBreach[] {
  const { files, references } = reading;
  return docs.flatMap((doc) =>
    doc.spans.flatMap((piece): PuniRuleBreach[] => {
      const span = piece.code;
      const reference = readPathReference(span);
      const placed = reference === undefined ? undefined : placeToken(files, doc, reference.path);
      if (
        reference === undefined ||
        placed === undefined ||
        !reachesReference(references, doc.path, placed)
      ) {
        return [];
      }
      const at = placeIn(piece);
      if (!files.isShown(placed)) {
        return [{ path: doc.path, message: `${at}names the missing path ${span}` }];
      }
      const missing = findMissingAnchor(files, placed, reference.fragment, anchors);
      return missing === undefined
        ? []
        : [
            {
              path: doc.path,
              message: `${at}names ${span}, but ${missing}`,
              remedy: `name a heading of ${placed}, or drop the fragment`,
            },
          ];
    }),
  );
}

const pathsRemedy = 'correct the path to one that exists, or remove it';

export const judgeMarkdownPaths: PuniRepositoryRule = {
  id: 'docs.paths',
  since: 1,
  until: 3,
  remedy: pathsRemedy,
  judge: (reading) => judgePaths(reading, listEarlierDocumentationCode(reading)),
};

export const judgeDocPaths: PuniRepositoryRule = {
  id: 'docs.paths',
  since: 3,
  until: 4,
  remedy: pathsRemedy,
  judge: (reading) => judgePaths(reading, listEveryDocCode(reading, 'path'), listReadAnchors),
};

export const judgeTypedDocPaths: PuniRepositoryRule = {
  id: 'docs.paths',
  since: 4,
  remedy: pathsRemedy,
  judge: (reading) => judgePaths(reading, listEveryDocCode(reading, 'type'), listReadAnchors),
};

function readScripts({
  files,
}: PuniRuleReading):
  { readonly scripts: ReadonlySet<string> } | { readonly breach: PuniRuleBreach } {
  if (!files.exists('package.json')) return { scripts: new Set() };
  const read = parseJson(files.readText('package.json'));
  if ('problem' in read) {
    return {
      breach: {
        path: 'package.json',
        message: read.problem,
        remedy: 'make package.json valid JSON',
      },
    };
  }
  const scripts = isRecord(read.value) ? read.value['scripts'] : undefined;
  const names = isRecord(scripts) ? Object.keys(scripts) : [];
  return { scripts: new Set(names) };
}

function findUnknownCommand(
  commands: readonly PuniCommandBrief[],
  program: string,
  words: readonly string[],
): { readonly known: string; readonly word: string } | undefined {
  const paths = new Set(commands.map((command) => command.path));
  let known = program;
  for (const [index, word] of words.entries()) {
    const next = `${known} ${word}`;
    if (paths.has(next)) {
      known = next;
      continue;
    }
    const isGroup = index < 2 || commands.some((command) => command.path.startsWith(`${known} `));
    return isGroup ? { known, word } : undefined;
  }
  return undefined;
}

const nxCommands: ReadonlySet<string> = new Set([
  'add',
  'affected',
  'connect',
  'daemon',
  'exec',
  'format',
  'format:check',
  'format:write',
  'g',
  'generate',
  'graph',
  'import',
  'init',
  'list',
  'migrate',
  'release',
  'repair',
  'report',
  'reset',
  'run',
  'run-many',
  'show',
  'sync',
  'sync:check',
  'view-logs',
  'watch',
]);

const projectName = String.raw`[A-Za-z0-9@][\w.@/-]*`;

function listNxProjects(code: string): string[] {
  const named: string[] = [];
  for (const match of code.matchAll(new RegExp(`\\bnx run (${projectName}):`, 'gu'))) {
    named.push(match[1] ?? '');
  }
  const targetFirst = new RegExp(`\\bnx ([a-z][\\w:-]*) (${projectName})(?=\\s|$)`, 'gu');
  for (const match of code.matchAll(targetFirst)) {
    if (!nxCommands.has(match[1] ?? '')) named.push(match[2] ?? '');
  }
  const nx = /\bnx\b/u.exec(code);
  if (nx !== null) {
    const rest = code.slice(nx.index);
    for (const match of rest.matchAll(/(?:^|\s)(?:-p|--projects)[ =]([^\s'"`]+)/gu)) {
      const names = (match[1] ?? '').split(',');
      named.push(...names.filter((name) => new RegExp(`^${projectName}$`, 'u').test(name)));
    }
  }
  return named;
}

function judgeCommands(reading: PuniRuleReading, docs: readonly PuniDocCode[]): PuniRuleBreach[] {
  const read = readScripts(reading);
  if ('breach' in read) return [read.breach];
  const { scripts } = read;
  const program = reading.commands[0]?.path.split(' ')[0];
  const projects = new Set(
    readProjectFiles(reading.files, repositoryScope).flatMap((file) => projectNameOf(file) ?? []),
  );
  return docs.flatMap((doc) =>
    [...doc.spans, ...doc.blocks].flatMap((piece): PuniRuleBreach[] => {
      const { path } = doc;
      const { code } = piece;
      const at = placeIn(piece);
      const breaches: PuniRuleBreach[] = [...code.matchAll(/\bbun run ([\w:.-]+)/gu)]
        .map((match) => match[1] ?? '')
        .filter((script) => !scripts.has(script))
        .map((script) => ({
          path,
          message: `${at}runs the script ${script}, which package.json does not define`,
          remedy: 'name a script the root package.json defines, or add the script there',
        }));
      for (const name of listNxProjects(code).filter((named) => !projects.has(named))) {
        breaches.push({
          path,
          message: `${at}names no Nx project ${name}`,
          remedy: 'name a project `bunx nx show projects` lists, or remove it',
        });
      }
      if (program === undefined) return breaches;
      for (const match of code.matchAll(new RegExp(`\\b${program}((?:\\s+[a-z][\\w-]*)+)`, 'gu'))) {
        const words = (match[1] ?? '').trim().split(/\s+/u);
        const unknown = findUnknownCommand(reading.commands, program, words);
        if (unknown !== undefined) {
          breaches.push({
            path,
            message: `${at}names no command ${unknown.known} ${unknown.word}`,
          });
        }
      }
      return breaches;
    }),
  );
}

const commandsRemedy = 'name a command that `puni --help` lists, or remove it';

export const judgeMarkdownCommands: PuniRepositoryRule = {
  id: 'docs.commands',
  since: 1,
  until: 3,
  remedy: commandsRemedy,
  judge: (reading) => judgeCommands(reading, listEarlierDocumentationCode(reading)),
};

export const judgeDocCommands: PuniRepositoryRule = {
  id: 'docs.commands',
  since: 3,
  until: 4,
  remedy: commandsRemedy,
  judge: (reading) => judgeCommands(reading, listEveryDocCode(reading, 'path')),
};

export const judgeTypedDocCommands: PuniRepositoryRule = {
  id: 'docs.commands',
  since: 4,
  remedy: commandsRemedy,
  judge: (reading) => judgeCommands(reading, listEveryDocCode(reading, 'type')),
};
