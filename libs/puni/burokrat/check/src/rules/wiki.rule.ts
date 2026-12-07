import { countWords, readMarkdown, repositoryScope } from '@puni-monorepo/shared-checkout';
import { pageWordBudget } from '../budgets';
import {
  type PuniDocSelection,
  isDocumentation,
  isSymbolName,
  listCode,
  readDeclaredType,
  selectsDocumentation,
} from '../docs';
import type { PuniRuleBreach, PuniRepositoryRule, PuniRuleReading } from '../finding';
import { readAsBefore } from '../links';
import { readTypedLink } from '../typed-links';

const configurationFiles = /\.(?:json|ya?ml|toml|sh)$/u;

function symbolNamesOf(code: readonly string[]): string[] {
  return code.flatMap((piece) =>
    [...piece.matchAll(/[A-Za-z_$][\w$]*/gu)]
      .map((match) => match[0])
      .filter((word) => isSymbolName(word)),
  );
}

export function listSymbolNames(text: string): string[] {
  return symbolNamesOf(listCode(text));
}

function listReadSymbolNames(reading: PuniRuleReading, path: string): string[] {
  const markdown = readMarkdown(reading.files.readText(path), readAsBefore);
  const typed = markdown.links.map((link) => readTypedLink(reading, path, link) !== undefined);
  return symbolNamesOf([
    ...markdown.spans
      .filter(({ link }) => link === undefined || typed[link] !== true)
      .map(({ code }) => code),
    ...markdown.codeLines.map(({ text }) => text),
  ]);
}

function judgeSymbols(
  reading: PuniRuleReading,
  selection: PuniDocSelection,
  listNames: (path: string) => readonly string[],
): PuniRuleBreach[] {
  const { files, references, sources } = reading;
  if (references.kind === 'within-project') return [];
  const visible = files.listVisible(repositoryScope);
  const isDoc = (path: string): boolean => selectsDocumentation(files, path, selection);
  const words = new Set<string>();
  for (const path of visible) {
    const isSource =
      sources.readerOf(path, Number.POSITIVE_INFINITY) !== undefined ||
      configurationFiles.test(path);
    if (!isSource || isDoc(path)) continue;
    for (const match of files.readText(path).matchAll(/[A-Za-z_$][\w$]*/gu)) words.add(match[0]);
  }
  return visible.filter(isDoc).flatMap((path) =>
    [...new Set(listNames(path))]
      .filter((name) => !words.has(name))
      .map((name): PuniRuleBreach => ({
        path,
        message: `names ${name}, which no source file holds`,
      })),
  );
}

const symbolsRemedy = 'name the symbol as the code now spells it, or remove it';

/** Readers of every epoch count: another file to find a word in only ever accepts more. */
export const judgeDocSymbols: PuniRepositoryRule = {
  id: 'docs.symbols',
  since: 1,
  until: 3,
  remedy: symbolsRemedy,
  judge: (reading) =>
    judgeSymbols(reading, 'path', (path) => listSymbolNames(reading.files.readText(path))),
};

export const judgeReadDocSymbols: PuniRepositoryRule = {
  id: 'docs.symbols',
  since: 3,
  until: 4,
  remedy: symbolsRemedy,
  judge: (reading) => judgeSymbols(reading, 'path', (path) => listReadSymbolNames(reading, path)),
};

export const judgeTypedDocSymbols: PuniRepositoryRule = {
  id: 'docs.symbols',
  since: 4,
  remedy: symbolsRemedy,
  judge: (reading) => judgeSymbols(reading, 'type', (path) => listReadSymbolNames(reading, path)),
};

function judgePageWords(
  { files, scope }: PuniRuleReading,
  isPage: (path: string) => boolean,
): PuniRuleBreach[] {
  return files
    .listVisible(scope)
    .filter(isPage)
    .flatMap((path) => {
      const words = countWords(files.readText(path));
      return words <= pageWordBudget
        ? []
        : [{ path, message: `has ${String(words)} words; at most ${String(pageWordBudget)}` }];
    });
}

const pageWordsRemedy = `split the page into pages that each answer one read-when, or move what one library owns into its JSDoc, until each holds at most ${String(pageWordBudget)} words`;

/** A page is read whole into an agent's context. */
export const limitPageWords: PuniRepositoryRule = {
  id: 'docs.words',
  since: 1,
  until: 4,
  remedy: pageWordsRemedy,
  judge: (reading) =>
    judgePageWords(reading, (path) => isDocumentation(path) && path.startsWith('wiki/')),
};

export const limitTypedPageWords: PuniRepositoryRule = {
  id: 'docs.words',
  since: 4,
  remedy: pageWordsRemedy,
  judge: (reading) =>
    judgePageWords(reading, (path) => readDeclaredType(reading.files, path) === 'wiki-page'),
};
