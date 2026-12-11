import { join, posix } from 'node:path';
import {
  explainDefect,
  glossaryDocRulesVersion,
  glossarySectionTitles,
  readMarkdown,
  termKeyOf,
  type PuniGlossaryEntry,
  glossaryMatchOf,
  glossaryPath,
  glossaryRemedy,
  readGlossary,
  readPuniCommandWords,
} from '@puni-monorepo/shared-checkout';
import {
  refuseCall,
  type PuniServiceTable,
  serviceOf,
  unlessStopped,
} from '@puni-monorepo/shared-service';
import type {
  PuniWikiCommandSignatures,
  PuniWikiGlossaryOutcome,
  PuniWikiGlossaryInput,
  PuniWikiGlossaryPrinter,
  PuniWikiRequirements,
} from './contract';

const glossaryDirectory = posix.dirname(glossaryPath);

/** A definition's links are relative to the glossary; printed, they are relative to the repository root, as the map's are. */
function linkFromRoot(line: string): string {
  return line.replace(
    /\]\(<?([^)\s>]+)>?((?:\s+"[^"]*")?)\)/gu,
    (whole, destination: string, title: string) => {
      if (/^[A-Za-z][\w+.-]*:/u.test(destination) || destination.startsWith('/')) return whole;
      const target = destination.startsWith('#')
        ? `${glossaryPath}${destination}`
        : posix.normalize(posix.join(glossaryDirectory, destination));
      return `](${target}${title})`;
    },
  );
}

const entryLink = ({ term, anchor }: PuniGlossaryEntry): string =>
  `[${term}](${glossaryPath}#${anchor})`;

function lookupCommandOf(invocation: string): string {
  return `${invocation} burokrat wiki glossary`;
}

function tokensOf(text: string): string[] {
  return termKeyOf(text).match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

function matchesSearch(entry: PuniGlossaryEntry, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const { prose, spans } = readMarkdown(entry.definition.join('\n'), {
    frontMatter: 'prose',
    comments: 'skip',
    linkDestinations: 'skip',
  });
  const words = new Set(
    tokensOf(
      [
        entry.term,
        ...entry.aliases,
        ...prose.map(({ text }) => text),
        ...spans.map(({ code }) => code),
      ].join(' '),
    ),
  );
  return tokens.every((token) => words.has(token));
}

function jsonEntryOf({ term, section, aliases, definition, anchor, rejected }: PuniGlossaryEntry) {
  return { term, section, aliases, definition, anchor, rejected };
}

function listingTextOf(entries: readonly PuniGlossaryEntry[], invocation: string): string {
  const lines: string[] = [];
  let section: PuniGlossaryEntry['section'] = null;
  for (const entry of entries) {
    if (entry.section !== null && entry.section !== section) {
      section = entry.section;
      if (lines.length > 0) lines.push('');
      lines.push(`## ${glossarySectionTitles[section]}`, '');
    }
    lines.push(
      entry.aliases.length === 0
        ? `- ${entryLink(entry)}`
        : `- ${entryLink(entry)}, also ${entry.aliases.join(', ')}`,
    );
  }
  if (entries.length === 0) lines.push('No matching terms.');
  return [
    '# Glossary',
    '',
    ...lines,
    '',
    `Print a term with \`${lookupCommandOf(invocation)} <term>\`.`,
    '',
  ].join('\n');
}

function entryTextOf(entry: PuniGlossaryEntry, { note }: { readonly note?: string } = {}): string {
  const fields = [
    ...(entry.aliases.length === 0 ? [] : [`- Aliases: ${entry.aliases.join(', ')}`]),
    ...(entry.rejected.length === 0 ? [] : [`- Rejected: ${entry.rejected.join(', ')}`]),
    `- Entry: ${glossaryPath}#${entry.anchor}`,
  ];
  return [
    `# ${entry.term}`,
    '',
    ...(note === undefined ? [] : [note, '']),
    ...entry.definition.map(linkFromRoot),
    '',
    ...fields,
    '',
  ].join('\n');
}

export function createWikiGlossaryPrinter({
  checkoutRegistry,
  checkoutFiles,
}: PuniWikiRequirements): PuniWikiGlossaryPrinter {
  const print = (
    cwd: string,
    { term, search, section, json }: PuniWikiGlossaryInput,
  ): PuniWikiGlossaryOutcome => {
    if (term !== undefined && (search !== undefined || section !== undefined)) {
      return {
        kind: 'refused',
        reason: 'use TERM alone for exact lookup, or --search and --section to filter a listing',
      };
    }
    const tokens = tokensOf(search ?? '');
    if (search !== undefined && tokens.length === 0) {
      return { kind: 'refused', reason: 'give --search at least one word' };
    }
    const repository = checkoutRegistry.locate(cwd);
    if (repository.type !== 'system-state') {
      const file = join(repository.root, 'puni.json');
      return {
        kind: 'defective',
        reason: `wiki glossary needs the system-state repository; ${file} declares this-repo-type ${repository.type}`,
      };
    }
    const files = checkoutFiles.open(repository.root, repository.type);
    if (files.describe(glossaryPath) !== 'file' || !files.isShown(glossaryPath)) {
      const format =
        repository.registry.rulesVersion >= glossaryDocRulesVersion
          ? `declare puni-doc-type: wiki-glossary and put each term under a ### heading in the ## ${glossarySectionTitles.puni} or ## ${glossarySectionTitles.general} section`
          : 'add it as a wiki page, a ## heading for each term';
      return {
        kind: 'defective',
        reason: `this repository keeps no glossary: ${glossaryPath} is missing; fix: ${format}`,
      };
    }
    const glossary = readGlossary(files.readText(glossaryPath), repository.registry.rulesVersion);
    if (glossary.defects.length > 0) {
      const named = glossary.defects.map(({ message }) => `${glossaryPath}: ${message}`);
      return { kind: 'defective', reason: `${named.join('; ')}; fix: ${glossaryRemedy}` };
    }
    const invocation = readPuniCommandWords(files);
    if (term === undefined) {
      const entries = glossary.entries.filter(
        (entry) =>
          (section === undefined || entry.section === section) && matchesSearch(entry, tokens),
      );
      return {
        kind: 'printed',
        text: json
          ? JSON.stringify(entries.map(jsonEntryOf)) + '\n'
          : listingTextOf(entries, invocation),
      };
    }
    const match = glossaryMatchOf(glossary, term);
    if (json && match.kind !== 'unknown') {
      return { kind: 'printed', text: JSON.stringify(jsonEntryOf(match.entry)) + '\n' };
    }
    switch (match.kind) {
      case 'term':
        return { kind: 'printed', text: entryTextOf(match.entry) };
      case 'alias':
        return {
          kind: 'printed',
          text: entryTextOf(match.entry, {
            note: `${match.alias} is an alias of ${match.entry.term}.`,
          }),
        };
      case 'rejected':
        return {
          kind: 'printed',
          text: entryTextOf(match.entry, {
            note: `The glossary rejects ${JSON.stringify(match.wording)}; write ${match.entry.term}.`,
          }),
        };
      case 'unknown':
        return {
          kind: 'unknown',
          term,
          listing: `its terms: ${glossary.entries.map((entry) => entry.term).join(', ') || 'none'}; \`${lookupCommandOf(invocation)}\` lists them with their aliases`,
        };
    }
  };
  return {
    print(cwd, input) {
      try {
        return print(cwd, input);
      } catch (caught) {
        const reason = explainDefect(caught);
        if (reason === undefined) throw caught;
        return { kind: 'defective', reason, cause: caught };
      }
    },
  };
}

export function createWikiGlossaryServices({
  wikiGlossaryPrinter,
}: {
  readonly wikiGlossaryPrinter: PuniWikiGlossaryPrinter;
}): PuniServiceTable<Pick<PuniWikiCommandSignatures, 'burokrat wiki glossary'>> {
  return {
    'burokrat wiki glossary': serviceOf('burokrat wiki glossary', (root, input) => {
      const outcome = unlessStopped(wikiGlossaryPrinter.print(root, input));
      if (outcome.kind === 'printed') return { text: outcome.text };
      return refuseCall(
        `the glossary has no term, alias or rejected wording ${JSON.stringify(outcome.term)}; ${outcome.listing}`,
      );
    }),
  };
}
