import {
  type PuniCheckoutFiles,
  type PuniGlossary,
  type PuniGlossaryEntry,
  glossaryDocRulesVersion,
  glossaryPath,
  glossaryRemedy,
  isMarkdown,
  readGlossary,
  readMarkdown,
  repositoryScope,
} from '@puni-monorepo/shared-checkout';
import { readDeclaredType } from '../docs';
import type { PuniRuleBreach, PuniRepositoryRule } from '../finding';

const glossaryRulesVersion = 18;

/** `undefined` where the repository keeps no glossary, which is no finding. */
function glossaryOf(files: PuniCheckoutFiles, rulesVersion: number): PuniGlossary | undefined {
  if (files.describe(glossaryPath) !== 'file' || !files.isShown(glossaryPath)) return undefined;
  return readGlossary(files.readText(glossaryPath), rulesVersion);
}

/** Holds the glossary's structure and names; its links are judged by `links.resolve`, like any page's. */
export const judgeGlossaryEntries: PuniRepositoryRule = {
  id: 'glossary.entries',
  since: glossaryRulesVersion,
  remedy: glossaryRemedy,
  judge: ({ files, registry }) =>
    (glossaryOf(files, registry.rulesVersion)?.defects ?? []).map(({ message }) => ({
      path: glossaryPath,
      message,
    })),
};

const syntaxCharacter = /[\\^$.*+?()[\]{}|/]/gu;

/** Separators match as `termKeyOf` folds them; a letter, digit, hyphen or underscore on either side is another word. */
function wordingPattern(wording: string): RegExp {
  const words = wording
    .trim()
    .split(/[\s_-]+/u)
    .map((word) => word.replace(syntaxCharacter, '\\$&'));
  return new RegExp(`(?<![\\p{L}\\p{N}_-])${words.join('[\\s_-]+')}(?![\\p{L}\\p{N}_-])`, 'giu');
}

const blank = (written: string): string => ' '.repeat(written.length);

/** Blanks link targets, URLs and double-quoted text, where a page names wording to talk about it. */
function surfaceOf(prose: string): string {
  return prose
    .replace(/\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"]*")?\)/gu, blank)
    .replace(/\]\[[^\]]*\]/gu, blank)
    .replace(/<[A-Za-z][\w+.-]*:[^>\s]*>/gu, blank)
    .replace(/\b[A-Za-z][\w+.-]*:\/\/\S+/gu, blank)
    .replace(/"[^"]*"|“[^”]*”/gu, blank);
}

interface PuniRejection {
  readonly entry: PuniGlossaryEntry;
  readonly pattern: RegExp;
}

function pageBreachesOf(
  files: PuniCheckoutFiles,
  path: string,
  rejections: readonly PuniRejection[],
  skipped: ReadonlySet<number>,
): PuniRuleBreach[] {
  const page = files.readText(path);
  const lines = page.split('\n');
  const { prose } = readMarkdown(page, { frontMatter: 'skip', comments: 'skip' });
  return prose.flatMap(({ text, line }) => {
    if (skipped.has(line)) return [];
    const surface = surfaceOf(text);
    return rejections.flatMap(({ entry, pattern }) =>
      [...surface.matchAll(pattern)]
        // Both masks preserve offsets. A finding must match the original, uninterrupted text.
        .filter(
          ({ 0: written, index }) =>
            lines[line - 1]?.slice(index, index + written.length) === written,
        )
        .map(([written]): PuniRuleBreach => ({
          path,
          message: `line ${String(line)} writes ${JSON.stringify(written)}, which the glossary rejects for ${entry.term}`,
          remedy: `write ${entry.term} (${glossaryPath}#${entry.anchor}), or put the wording in double quotes where the page talks about it`,
        })),
    );
  });
}

/** Only wording an entry rejects, only in wiki pages: a word with several meanings is left to review. */
export const judgeGlossaryWording: PuniRepositoryRule = {
  id: 'glossary.wording',
  since: glossaryRulesVersion,
  remedy: 'write the term the glossary gives for that wording',
  judge({ files, registry }) {
    const glossary = glossaryOf(files, registry.rulesVersion);
    if (glossary === undefined) return [];
    const rejections = glossary.entries.flatMap((entry) =>
      entry.rejected.map((wording) => ({ entry, pattern: wordingPattern(wording) })),
    );
    if (rejections.length === 0) return [];
    return files
      .listVisible(repositoryScope)
      .filter((path) => {
        if (!isMarkdown(path)) return false;
        const type = readDeclaredType(files, path);
        return (
          type === 'wiki-page' ||
          (registry.rulesVersion >= glossaryDocRulesVersion && type === 'wiki-glossary')
        );
      })
      .flatMap((path) =>
        pageBreachesOf(
          files,
          path,
          rejections,
          path === glossaryPath ? glossary.fieldLines : new Set<number>(),
        ),
      );
  },
};
