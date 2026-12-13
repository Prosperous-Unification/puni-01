import { join, posix } from 'node:path';
import {
  explainDefect,
  glossaryDocRulesVersion,
  glossarySectionTitles,
  readMarkdown,
  termKeyOf,
  type PuniGlossaryEntry,
  type PuniGlossaryMatch,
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

type PuniGlossaryHit = Exclude<PuniGlossaryMatch, { readonly kind: 'unknown' }>;

const glossaryDirectory = posix.dirname(glossaryPath);

function destinationFromRoot(destination: string): string {
  if (/^[A-Za-z][\w+.-]*:/u.test(destination) || destination.startsWith('/')) return destination;
  const path = /^[^?#]*/u.exec(destination)?.[0] ?? '';
  const fromRoot =
    path === '' ? glossaryPath : posix.normalize(posix.join(glossaryDirectory, path));
  return `${fromRoot}${destination.slice(path.length)}`;
}

/** Readable apart from the page: the definition with the link declarations it shares with other entries. */
function wholeDefinitionOf({ definition, sharedDeclarations }: PuniGlossaryEntry): string[] {
  return sharedDeclarations.length === 0
    ? [...definition]
    : [...definition, '', ...sharedDeclarations];
}

function readDefinition(entry: PuniGlossaryEntry) {
  return readMarkdown(wholeDefinitionOf(entry).join('\n'), {
    frontMatter: 'prose',
    comments: 'skip',
    linkDestinations: 'skip',
  });
}

/** The page links relative to itself; printed, a link starts from the repository root, as the map's do. */
function definitionFromRoot(entry: PuniGlossaryEntry): string[] {
  const lines = wholeDefinitionOf(entry);
  const rightmostFirst = [...readDefinition(entry).destinations].sort(
    (left, right) => right.column - left.column,
  );
  for (const { destination, line, column } of rightmostFirst) {
    const written = lines[line - 1] ?? '';
    lines[line - 1] =
      written.slice(0, column) +
      destinationFromRoot(destination) +
      written.slice(column + destination.length);
  }
  return lines;
}

const entryLink = ({ term, anchor }: PuniGlossaryEntry): string =>
  `[${term}](${glossaryPath}#${anchor})`;

function glossaryCommandOf(invocation: string): string {
  return `${invocation} burokrat wiki glossary`;
}

function tokensOf(text: string): string[] {
  return termKeyOf(text).match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

function matchesSearch(entry: PuniGlossaryEntry, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const { prose, spans, codeLines } = readDefinition(entry);
  const words = new Set(
    tokensOf(
      [
        entry.term,
        ...entry.aliases,
        ...prose.map(({ text }) => text),
        ...spans.map(({ code }) => code),
        ...codeLines.map(({ text }) => text),
      ].join(' '),
    ),
  );
  return tokens.every((token) => words.has(token));
}

function jsonEntryOf(entry: PuniGlossaryEntry) {
  const { term, section, aliases, anchor, rejected } = entry;
  return { term, section, aliases, definition: definitionFromRoot(entry), anchor, rejected };
}

/** The name as the glossary writes it, which the one looked up may spell in another case or spacing. */
function matchedNameOf(match: PuniGlossaryHit): string {
  switch (match.kind) {
    case 'term':
      return match.entry.term;
    case 'alias':
      return match.alias;
    case 'rejected':
      return match.wording;
  }
}

function noteOf(match: PuniGlossaryHit): string | undefined {
  switch (match.kind) {
    case 'term':
      return undefined;
    case 'alias':
      return `${match.alias} is an alias of ${match.entry.term}.`;
    case 'rejected':
      return `The glossary rejects ${JSON.stringify(match.wording)}; write ${match.entry.term}.`;
  }
}

function listingTextOf(entries: readonly PuniGlossaryEntry[], glossaryCommand: string): string {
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
    `Print a term with \`${glossaryCommand} <term>\`.`,
    '',
  ].join('\n');
}

function matchTextOf(match: PuniGlossaryHit): string {
  const { entry } = match;
  const note = noteOf(match);
  const fields = [
    ...(entry.aliases.length === 0 ? [] : [`- Aliases: ${entry.aliases.join(', ')}`]),
    ...(entry.rejected.length === 0 ? [] : [`- Rejected: ${entry.rejected.join(', ')}`]),
    `- Entry: ${glossaryPath}#${entry.anchor}`,
  ];
  return [
    `# ${entry.term}`,
    '',
    ...(note === undefined ? [] : [note, '']),
    ...definitionFromRoot(entry),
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
    if (section !== undefined && !glossary.hasSections) {
      return {
        kind: 'refused',
        reason: `--section needs a glossary with sections, and ${glossaryPath} has none; fix: leave --section out, or make the page a wiki-glossary, which rules version ${String(glossaryDocRulesVersion)} added`,
      };
    }
    const glossaryCommand = glossaryCommandOf(readPuniCommandWords(files));
    if (term === undefined) {
      const entries = glossary.entries.filter(
        (entry) =>
          (section === undefined || entry.section === section) && matchesSearch(entry, tokens),
      );
      return {
        kind: 'printed',
        text: json
          ? JSON.stringify(entries.map(jsonEntryOf)) + '\n'
          : listingTextOf(entries, glossaryCommand),
      };
    }
    const match = glossaryMatchOf(glossary, term);
    if (match.kind === 'unknown') {
      return {
        kind: 'unknown',
        term,
        terms: glossary.entries.map((entry) => entry.term),
        glossaryCommand,
      };
    }
    return {
      kind: 'printed',
      text: json
        ? `${JSON.stringify({ ...jsonEntryOf(match.entry), match: match.kind, matched: matchedNameOf(match) })}\n`
        : matchTextOf(match),
    };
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
      const { term, terms, glossaryCommand } = outcome;
      return refuseCall(
        `the glossary has no term, alias or rejected wording ${JSON.stringify(term)}; its terms: ${terms.join(', ') || 'none'}; \`${glossaryCommand}\` lists them with their aliases`,
      );
    }),
  };
}
