import { join, posix } from 'node:path';
import {
  explainDefect,
  type PuniGlossary,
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

function listingTextOf(glossary: PuniGlossary, invocation: string): string {
  const lines = glossary.entries.map((entry) =>
    entry.aliases.length === 0
      ? `- ${entryLink(entry)}`
      : `- ${entryLink(entry)}, also ${entry.aliases.join(', ')}`,
  );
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
  const print = (cwd: string, term: string | undefined): PuniWikiGlossaryOutcome => {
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
      return {
        kind: 'defective',
        reason: `this repository keeps no glossary: ${glossaryPath} is missing; fix: add it as a wiki page, a ## heading for each term`,
      };
    }
    const glossary = readGlossary(files.readText(glossaryPath));
    if (glossary.defects.length > 0) {
      const named = glossary.defects.map(({ message }) => `${glossaryPath}: ${message}`);
      return { kind: 'defective', reason: `${named.join('; ')}; fix: ${glossaryRemedy}` };
    }
    const invocation = readPuniCommandWords(files);
    if (term === undefined) return { kind: 'printed', text: listingTextOf(glossary, invocation) };
    const match = glossaryMatchOf(glossary, term);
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
    print(cwd, term) {
      try {
        return print(cwd, term);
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
      const outcome = unlessStopped(wikiGlossaryPrinter.print(root, input.term));
      if (outcome.kind === 'printed') return { text: outcome.text };
      return refuseCall(
        `the glossary has no term, alias or rejected wording ${JSON.stringify(outcome.term)}; ${outcome.listing}`,
      );
    }),
  };
}
