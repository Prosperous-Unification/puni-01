import {
  countWords,
  glossaryDocRulesVersion,
  readMarkdown,
  repositoryScope,
} from '@puni-monorepo/shared-checkout';
import { glossaryWordBudget, pageWordBudget } from '../budgets';
import { isSymbolName, isTypedDocumentation, readDeclaredType } from '../docs';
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
  listNames: (path: string) => readonly string[],
): PuniRuleBreach[] {
  const { files, references, sources } = reading;
  if (references.kind === 'within-project') return [];
  const visible = files.listVisible(repositoryScope);
  const isDoc = (path: string): boolean => isTypedDocumentation(files, path);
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

/** Readers of every rules version count: another file to find a word in only ever accepts more. */
export const judgeTypedDocSymbols: PuniRepositoryRule = {
  id: 'docs.symbols',
  since: 4,
  remedy: symbolsRemedy,
  judge: (reading) => judgeSymbols(reading, (path) => listReadSymbolNames(reading, path)),
};

function judgePageWords(
  { files, scope }: PuniRuleReading,
  isPage: (path: string) => boolean,
  budget: number,
): PuniRuleBreach[] {
  return files
    .listVisible(scope)
    .filter(isPage)
    .flatMap((path) => {
      const words = countWords(files.readText(path));
      return words <= budget
        ? []
        : [{ path, message: `has ${String(words)} words; at most ${String(budget)}` }];
    });
}

const pageWordsRemedy = `split the page into pages that each answer one read-when, or move what one library owns into its JSDoc, until each holds at most ${String(pageWordBudget)} words`;

/** A page is read whole into an agent's context. */
export const limitTypedPageWords: PuniRepositoryRule = {
  id: 'docs.words',
  since: 4,
  remedy: pageWordsRemedy,
  judge: (reading) =>
    judgePageWords(
      reading,
      (path) => readDeclaredType(reading.files, path) === 'wiki-page',
      pageWordBudget,
    ),
};

export const limitGlossaryWords: PuniRepositoryRule = {
  id: 'glossary.words',
  since: glossaryDocRulesVersion,
  remedy: `shorten definitions and link to their sources until the glossary holds at most ${String(glossaryWordBudget)} words`,
  judge: (reading) =>
    judgePageWords(
      reading,
      (path) => readDeclaredType(reading.files, path) === 'wiki-glossary',
      glossaryWordBudget,
    ),
};
