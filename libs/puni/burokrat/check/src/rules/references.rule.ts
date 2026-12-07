import { posix } from 'node:path';
import {
  findOwner,
  isMarkdown,
  type PuniMarkdownOptions,
  readMarkdown,
  repositoryScope,
  type PuniSourceReader,
} from '@puni-monorepo/shared-checkout';

const skipHidden: PuniMarkdownOptions = { frontMatter: 'skip', comments: 'skip' };
import { type PuniDocSelection, isTypedDocumentation, selectsDocumentation } from '../docs';
import {
  type PuniRuleBreach,
  reachesReference,
  type PuniRepositoryRule,
  type PuniRuleReading,
} from '../finding';
import { isGeneratedFile, readAttributes } from '../generated-files';
import { resolveTarget } from '../links';
import { readSourceFile } from '../source-files';
import { readTypedLink, splitDestination } from '../typed-links';
import { listCommentedFiles } from './docs.rule';

/** In the order TypeScript tries them. */
const moduleExtensions = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'];
const typescriptFor: Readonly<Record<string, readonly string[]>> = {
  '.js': ['.ts', '.tsx', '.d.ts'],
  '.jsx': ['.tsx', '.d.ts'],
  '.mjs': ['.mts', '.d.mts'],
  '.cjs': ['.cts', '.d.cts'],
};

function resolveModule(
  reading: PuniRuleReading,
  from: string,
  specifier: string,
): string | undefined {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return undefined;
  const base = posix.normalize(posix.join(posix.dirname(from), specifier));
  const written = posix.extname(base);
  const stem = base.slice(0, base.length - written.length);
  const mapped = typescriptFor[written];
  const candidates =
    mapped === undefined
      ? [
          base,
          ...moduleExtensions.map((extension) => `${base}${extension}`),
          ...moduleExtensions.map((extension) => `${base}/index${extension}`),
        ]
      : [...mapped.map((extension) => `${stem}${extension}`), base];
  return candidates.find(
    (candidate) =>
      reading.files.describe(candidate) === 'file' &&
      reading.files.isShown(candidate) &&
      reading.sources.readerOf(candidate, reading.registry.rules) !== undefined,
  );
}

interface Declared {
  readonly names: ReadonlySet<string>;
  readonly unfollowed: readonly string[];
  readonly crossed: boolean;
  readonly deferred: boolean;
}

/** A `within-project` run reads no other project's module, since its cache holds only its own files. */
function readDeclared(reading: PuniRuleReading, path: string): Declared {
  const { references } = reading;
  const projects = references.kind === 'all' ? [] : references.projects;
  const owner = findOwner(projects, path);
  const names = new Set<string>();
  const unfollowed: string[] = [];
  const seen = new Set<string>();
  let crossed = false;
  let deferred = false;
  const visit = (file: string, hop: number): void => {
    if (seen.has(file)) return;
    seen.add(file);
    if (references.kind !== 'all' && findOwner(projects, file) !== owner) {
      crossed = true;
      if (references.kind === 'within-project') {
        deferred = true;
        return;
      }
    }
    const read = readSourceFile(reading, file);
    if (read === undefined) return;
    for (const { name } of read.declarations) {
      if (hop === 0 || (name !== 'default' && !name.startsWith('default.'))) names.add(name);
    }
    for (const specifier of read.reexports) {
      const module = resolveModule(reading, file, specifier);
      if (module === undefined) unfollowed.push(specifier);
      else visit(module, hop + 1);
    }
  };
  visit(path, 0);
  return { names, unfollowed, crossed, deferred };
}

function judgeReferences(
  reading: PuniRuleReading,
  judgesTyped: (path: string) => boolean,
): PuniRuleBreach[] {
  const { files, scope, references } = reading;
  return files
    .listVisible(scope)
    .filter(isMarkdown)
    .flatMap((path) =>
      readMarkdown(files.readText(path), skipHidden).links.flatMap((link): PuniRuleBreach[] => {
        const { target } = splitDestination(link.destination);
        const resolved = target === '' ? undefined : resolveTarget(path, target);
        if (resolved === undefined) return [];
        const reached = reachesReference(references, path, resolved);
        if (!reached && references.kind !== 'cross-project') return [];
        if (reached && !path.endsWith('.md') && !files.isShown(resolved)) {
          return [
            {
              path,
              message: `line ${String(link.line)} links to missing ${target}`,
              remedy: 'point the link at a path that exists, or remove it',
            },
          ];
        }
        if (!judgesTyped(path)) return [];
        const typed = readTypedLink(reading, path, link);
        if (typed === undefined) return [];
        const { names, unfollowed, crossed, deferred } = readDeclared(reading, typed.resolved);
        if (!reached && !crossed) return [];
        if (deferred || names.has(typed.fragment)) return [];
        const passed =
          unfollowed.length === 0
            ? ''
            : `; it re-exports ${unfollowed.join(', ')}, which this check does not follow`;
        return [
          {
            path,
            message: `line ${String(link.line)} links to ${typed.written}, but ${typed.resolved} declares no ${typed.fragment}${passed}`,
          },
        ];
      }),
    );
}

const referencesRemedy =
  'point the #fragment at a symbol the file declares, as Name or Name.member';

export const judgeDocReferences: PuniRepositoryRule = {
  id: 'docs.references',
  since: 3,
  until: 4,
  remedy: referencesRemedy,
  judge: (reading) => judgeReferences(reading, () => true),
};

export const judgeTypedDocReferences: PuniRepositoryRule = {
  id: 'docs.references',
  since: 4,
  remedy: referencesRemedy,
  judge: (reading) => judgeReferences(reading, (path) => isTypedDocumentation(reading.files, path)),
};

function indexExports(reading: PuniRuleReading): ReadonlyMap<string, string> {
  const attributes = readAttributes(reading.files);
  const declaring = new Map<string, string>();
  for (const path of reading.files.listVisible(repositoryScope)) {
    if (isGeneratedFile(attributes, path)) continue;
    for (const { name, exported, reexported } of readSourceFile(reading, path)?.declarations ??
      []) {
      if (exported && !reexported && !declaring.has(name)) declaring.set(name, path);
    }
  }
  return declaring;
}

const symbolOf = (code: string): string => code.replace(/\(\)$/u, '');

const symbolPath = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/u;

const plainWord = /^[a-z][a-z0-9]*$/u;

function judgeSpans(reading: PuniRuleReading, selection: PuniDocSelection): PuniRuleBreach[] {
  const { files, scope, references } = reading;
  if (references.kind === 'within-project') return [];
  const declaring = indexExports(reading);
  return files
    .listVisible(scope)
    .filter((path) => selectsDocumentation(files, path, selection))
    .flatMap((path) => {
      const markdown = readMarkdown(files.readText(path), skipHidden);
      const typed = markdown.links.map((link) => readTypedLink(reading, path, link));
      const judged = new Set<number>(
        typed.flatMap((link, index) =>
          link !== undefined && !readDeclared(reading, link.resolved).names.has(link.fragment)
            ? [index]
            : [],
        ),
      );
      const breaches: PuniRuleBreach[] = [];
      const given = new Set<string>();
      for (const { code, line, link } of markdown.spans) {
        const symbol = symbolOf(code);
        const owner = plainWord.test(symbol) ? undefined : declaring.get(symbol);
        if (owner === undefined || (link !== undefined && judged.has(link))) continue;
        if (link !== undefined && typed[link]?.fragment === symbol) continue;
        if (link !== undefined) judged.add(link);
        const where =
          link === undefined
            ? 'without linking it'
            : `in a link to ${markdown.links[link]?.destination ?? ''}`;
        const message = `line ${String(line)} names the symbol ${symbol}, which ${owner} exports, ${where}`;
        if (given.has(message)) continue;
        given.add(message);
        breaches.push({ path, message });
      }
      for (const [index, link] of markdown.links.entries()) {
        const fragment = typed[index]?.fragment;
        if (judged.has(index) || link.code === undefined || fragment === undefined) continue;
        const text = symbolOf(link.code);
        if (text === fragment || !symbolPath.test(text)) continue;
        breaches.push({
          path,
          message: `line ${String(link.line)} links ${symbolOf(link.code)} to ${link.destination}, a fragment naming another symbol`,
          remedy: 'make the link text the symbol its fragment names',
        });
      }
      return breaches;
    });
}

const spansRemedy =
  'link the symbol to the file that declares it, as [`name`](path#name), its text the fragment';

export const judgeDocSpans: PuniRepositoryRule = {
  id: 'docs.spans',
  since: 3,
  until: 4,
  remedy: spansRemedy,
  judge: (reading) => judgeSpans(reading, 'path'),
};

export const judgeTypedDocSpans: PuniRepositoryRule = {
  id: 'docs.spans',
  since: 4,
  remedy: spansRemedy,
  judge: (reading) => judgeSpans(reading, 'type'),
};

function collectRepositoryNames(reading: PuniRuleReading): {
  readonly ambient: ReadonlySet<string>;
  readonly augmented: ReadonlySet<string>;
} {
  const ambient = new Set<string>();
  const augmented = new Set<string>();
  for (const path of reading.files.listVisible(repositoryScope)) {
    const read = readSourceFile(reading, path);
    for (const name of read?.ambient ?? []) ambient.add(name);
    for (const { module, name } of read?.augmented ?? []) {
      const target = resolveModule(reading, path, module);
      if (target !== undefined) augmented.add(`${target}#${name}`);
    }
  }
  return { ambient, augmented };
}

export const judgeDocLinks: PuniRepositoryRule = {
  id: 'docs.comment-links',
  since: 3,
  remedy:
    'name it so it resolves where the comment is, or link it by a typed path#symbol reference in prose',
  judge(reading) {
    if (reading.references.kind === 'within-project') return [];
    let repository: ReturnType<typeof collectRepositoryNames> | undefined;
    const breaches: PuniRuleBreach[] = [];
    const reported = new Set<PuniSourceReader>();
    for (const path of listCommentedFiles(reading)) {
      const reader = reading.sources.readerOf(path, reading.registry.rules);
      const read = readSourceFile(reading, path);
      if (reader === undefined || read === undefined) continue;
      for (const { target, line, head, resolved, memberMissing } of read.links) {
        if (resolved) continue;
        repository ??= collectRepositoryNames(reading);
        if (memberMissing) {
          if (!repository.augmented.has(`${path}#${head}`)) {
            breaches.push({
              path,
              message: `line ${String(line)} links ${target}, a member ${head} does not declare`,
            });
          }
          continue;
        }
        if (repository.ambient.has(head)) continue;
        const globals = reader.globals(reading.files.root);
        if (!reported.has(reader)) {
          reported.add(reader);
          for (const { name, listedIn } of globals.missing) {
            breaches.push({
              path: listedIn,
              message: `lists the types ${name}, which node_modules does not hold`,
              remedy: `install ${name}, or drop it from compilerOptions.types`,
            });
          }
        }
        if (!globals.names.has(head)) {
          breaches.push({
            path,
            message: `line ${String(line)} links ${target}, which names nothing visible there`,
          });
        }
      }
    }
    return breaches;
  },
};
