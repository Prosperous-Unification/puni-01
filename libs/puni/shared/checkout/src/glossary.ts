import { headingTitle, type PuniMarkdownReading, readMarkdown, slugHeading } from './markdown';
import type { PuniMarkdownLine } from './markdown-blocks';
import { glossaryPath, readDocType } from './doc-types';

export const glossarySections = ['puni', 'general'] as const;
export type PuniGlossarySection = (typeof glossarySections)[number];
export const glossarySectionTitles = { puni: 'PUNI terms', general: 'General terms' } as const;

export const glossaryRemedy = `give each term in ${glossaryPath} a plain heading, a definition and unique names in its "- Aliases:" and "- Rejected:" lines; use ### entries under ## ${glossarySectionTitles.puni} and ## ${glossarySectionTitles.general} in a wiki-glossary, or ## entries in a wiki-page`;

/** A null section marks an H2 entry from a `wiki-page` glossary. */
export interface PuniGlossaryEntry {
  readonly section: PuniGlossarySection | null;
  readonly term: string;
  readonly anchor: string;
  readonly line: number;
  /** As written, links relative to the glossary; no blank line opens or closes it. */
  readonly definition: readonly string[];
  /** The `[label]: destination` lines written elsewhere on the page that links of the definition use. */
  readonly sharedDeclarations: readonly string[];
  readonly aliases: readonly string[];
  /** Where a defect of the aliases is reported: the heading's line when the entry lists none. */
  readonly aliasesLine: number;
  /** Wording that only ever means this term: wiki prose writing it is a finding of `glossary.wording`. */
  readonly rejected: readonly string[];
  /** Where a defect of the rejected wording is reported: the heading's line when the entry lists none. */
  readonly rejectedLine: number;
}

interface PuniGlossaryDefect {
  readonly line: number;
  readonly message: string;
}

export interface PuniGlossary {
  /** Only a `wiki-glossary` has sections; every entry of a `wiki-page` has a null one. */
  readonly hasSections: boolean;
  readonly entries: readonly PuniGlossaryEntry[];
  readonly defects: readonly PuniGlossaryDefect[];
  /** The lines holding an entry's aliases or rejected wording: lists of names, not prose. */
  readonly fieldLines: ReadonlySet<number>;
}

export type PuniGlossaryMatch =
  | { readonly kind: 'term'; readonly entry: PuniGlossaryEntry }
  | { readonly kind: 'alias'; readonly entry: PuniGlossaryEntry; readonly alias: string }
  | { readonly kind: 'rejected'; readonly entry: PuniGlossaryEntry; readonly wording: string }
  | { readonly kind: 'unknown' };

/** Case, and runs of spaces, hyphens and underscores, do not tell two names apart: `Work-item` is `work item`. */
export function termKeyOf(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_-]+/gu, ' ')
    .trim();
}

const fieldLine = /^- (Aliases|Rejected):(.*)$/u;
const plainTerm = /^[\p{L}\p{N}](?:[\p{L}\p{N} '’-]*[\p{L}\p{N}])?$/u;

type PuniFieldLabel = 'Aliases' | 'Rejected';

interface PuniEntryField {
  readonly names: readonly string[];
  readonly line: number;
}

interface PuniEntryDraft {
  readonly section: PuniGlossarySection | null;
  readonly term: string;
  readonly anchor: string;
  readonly line: number;
  readonly body: PuniMarkdownLine[];
  readonly fields: Map<PuniFieldLabel, PuniEntryField>;
}

function firstBodyLine(lines: readonly string[]): number {
  if (lines[0] !== '---') return 0;
  const close = lines.indexOf('---', 1);
  return close === -1 ? 0 : close + 1;
}

function withoutBlankEnds(lines: readonly string[]): string[] {
  const kept = [...lines];
  while (kept[0]?.trim() === '') kept.shift();
  while (kept.at(-1)?.trim() === '') kept.pop();
  return kept;
}

function sharedDeclarationsOf(
  body: readonly PuniMarkdownLine[],
  { references, declarations }: PuniMarkdownReading,
): string[] {
  const own = new Set(body.map(({ line }) => line));
  const used = new Set(references.filter(({ line }) => own.has(line)).map(({ label }) => label));
  for (const { label, line } of declarations) if (own.has(line)) used.delete(label);
  return [...used].flatMap((label) => {
    const declaration = declarations.find((each) => each.label === label);
    return declaration === undefined ? [] : [declaration.text];
  });
}

/** Readable apart from the page: the definition with the link declarations it shares with other entries. */
export function wholeDefinitionOf({ definition, sharedDeclarations }: PuniGlossaryEntry): string[] {
  return sharedDeclarations.length === 0
    ? [...definition]
    : [...definition, '', ...sharedDeclarations];
}

/** A wiki-page uses H2 for terms. A wiki-glossary uses H2 for sections and H3 for terms. */
export function readGlossary(text: string, rulesVersion: number): PuniGlossary {
  const markdownText = text.replaceAll('\r\n', '\n');
  const declared = readDocType(markdownText, rulesVersion);
  const isSectioned = declared.kind === 'declared' && declared.type === 'wiki-glossary';
  const sections = new Set<PuniGlossarySection>();
  let section: PuniGlossarySection | null = null;
  let current: PuniEntryDraft | undefined;
  const lines = markdownText.split('\n');
  const markdown = readMarkdown(markdownText, { frontMatter: 'skip', comments: 'skip' });
  const proseLines = new Set(
    markdown.prose.filter(({ text: prose }) => prose.trim() !== '').map(({ line }) => line),
  );
  const definitionLines = new Set([
    ...proseLines,
    ...markdown.codeLines.filter(({ text: code }) => code.trim() !== '').map(({ line }) => line),
    ...markdown.links.map(({ line }) => line),
    ...markdown.spans.map(({ line }) => line),
  ]);
  const defects: PuniGlossaryDefect[] = [];
  const fieldLines = new Set<number>();
  const drafts: PuniEntryDraft[] = [];
  const anchors = new Map<string, { readonly line: number; readonly term?: string }>();
  const report = (line: number, message: string): void => {
    defects.push({ line, message: `line ${String(line)} ${message}` });
  };
  for (let at = firstBodyLine(lines); at < lines.length; at += 1) {
    const written = lines[at] ?? '';
    const line = at + 1;
    if (!proseLines.has(line)) {
      current?.body.push({ text: written, line });
      continue;
    }
    const heading =
      headingTitle(written) ?? (isSectioned && /^ {0,3}#{1,6}\s*$/u.test(written) ? '' : undefined);
    if (heading !== undefined) {
      const anchor = slugHeading(heading);
      const level = written.trimStart().match(/^#+/u)?.[0].length;
      if (level === (isSectioned ? 3 : 2)) {
        if (isSectioned && section === null)
          report(line, `places entry ${heading} outside a glossary section`);
        const previous = anchors.get(anchor);
        if (previous !== undefined && termKeyOf(previous.term ?? '') !== termKeyOf(heading)) {
          report(
            line,
            `gives ${heading} the anchor #${anchor}, which ${previous.term ?? 'a heading'} at line ${String(previous.line)} already uses`,
          );
        }
        if (!anchors.has(anchor)) anchors.set(anchor, { line, term: heading });
        if (!plainTerm.test(heading)) {
          report(
            line,
            `heads an entry with ${JSON.stringify(heading)}, not a plain term of letters, digits, spaces, hyphens and apostrophes`,
          );
        }
        current = { section, term: heading, anchor, line, body: [], fields: new Map() };
        drafts.push(current);
        continue;
      }
      if (isSectioned) {
        const previous = anchors.get(anchor);
        if (previous?.term !== undefined) {
          report(
            line,
            `gives a heading the anchor #${anchor}, already used by ${previous.term} at line ${String(previous.line)}`,
          );
        }
        current = undefined;
        if (level === 2) {
          section = glossarySections.find((key) => glossarySectionTitles[key] === heading) ?? null;
          if (section === null)
            report(line, `heads an unknown glossary section ${JSON.stringify(heading)}`);
          else if (sections.has(section)) report(line, `repeats the glossary section ${heading}`);
          else sections.add(section);
        } else if (level !== 1 || sections.size > 0) {
          report(
            line,
            `heads ${JSON.stringify(heading)} at level ${String(level)}; use ## for sections and ### for entries`,
          );
          section = null;
        }
      }
      if (!anchors.has(anchor)) anchors.set(anchor, { line });
    }
    if (current === undefined) continue;
    const field = fieldLine.exec(written);
    if (field === null) {
      current.body.push({ text: written, line });
      continue;
    }
    fieldLines.add(line);
    const label = field[1] === 'Aliases' ? 'Aliases' : 'Rejected';
    const names = (field[2] ?? '').split(',').map((name) => name.trim());
    if (current.fields.has(label)) {
      report(line, `lists the ${label} of ${current.term} a second time`);
      continue;
    }
    if (names.some((name) => termKeyOf(name) === '')) {
      report(line, `lists an empty name among the ${label} of ${current.term}`);
    }
    current.fields.set(label, { names: names.filter((name) => termKeyOf(name) !== ''), line });
  }
  if (isSectioned) {
    for (const key of glossarySections) {
      if (!sections.has(key))
        report(
          firstBodyLine(lines) + 1,
          `is missing glossary section ## ${glossarySectionTitles[key]}`,
        );
    }
  }
  const entries = drafts.map(({ section, term, anchor, line, body, fields }): PuniGlossaryEntry => {
    if (!body.some((piece) => definitionLines.has(piece.line))) {
      report(line, `defines ${term} with no text`);
    }
    const unlisted: PuniEntryField = { names: [], line };
    const aliases = fields.get('Aliases') ?? unlisted;
    const rejected = fields.get('Rejected') ?? unlisted;
    return {
      section,
      term,
      anchor,
      line,
      definition: withoutBlankEnds(body.map(({ text: written }) => written)),
      sharedDeclarations: sharedDeclarationsOf(body, markdown),
      aliases: aliases.names,
      aliasesLine: aliases.line,
      rejected: rejected.names,
      rejectedLine: rejected.line,
    };
  });
  defects.push(...nameDefectsOf(entries));
  return {
    hasSections: isSectioned,
    entries,
    defects: defects.sort((left, right) => left.line - right.line),
    fieldLines,
  };
}

interface PuniNameHolder {
  readonly entry: PuniGlossaryEntry;
  readonly role: 'term' | 'alias';
}

function holderDescription({ entry, role }: PuniNameHolder): string {
  return role === 'term'
    ? `${entry.term} at line ${String(entry.line)}`
    : `an alias of ${entry.term} at line ${String(entry.aliasesLine)}`;
}

/** A name two entries hold, or wording rejected where an entry names it, would make a lookup or a finding ambiguous. */
function nameDefectsOf(entries: readonly PuniGlossaryEntry[]): PuniGlossaryDefect[] {
  const defects: PuniGlossaryDefect[] = [];
  const report = (line: number, message: string): void => {
    defects.push({ line, message: `line ${String(line)} ${message}` });
  };
  const held = new Map<string, PuniNameHolder>();
  for (const entry of entries) {
    const key = termKeyOf(entry.term);
    const holder = held.get(key);
    if (holder === undefined) {
      held.set(key, { entry, role: 'term' });
    } else {
      report(entry.line, `heads ${entry.term}, which ${holderDescription(holder)} already names`);
    }
  }
  for (const entry of entries) {
    for (const alias of entry.aliases) {
      const key = termKeyOf(alias);
      const holder = held.get(key);
      if (holder === undefined) {
        held.set(key, { entry, role: 'alias' });
      } else if (holder.entry === entry) {
        report(entry.aliasesLine, `gives ${entry.term} the alias ${alias}, which it already names`);
      } else {
        report(
          entry.aliasesLine,
          `gives ${entry.term} the alias ${alias}, which ${holderDescription(holder)} already names`,
        );
      }
    }
  }
  const rejectedBy = new Map<string, PuniGlossaryEntry>();
  for (const entry of entries) {
    for (const wording of entry.rejected) {
      const key = termKeyOf(wording);
      const holder = held.get(key);
      const rival = rejectedBy.get(key);
      if (holder !== undefined) {
        report(
          entry.rejectedLine,
          `rejects ${wording} for ${entry.term}, but ${holderDescription(holder)} names it`,
        );
      } else if (rival !== undefined) {
        report(
          entry.rejectedLine,
          `rejects ${wording} for ${entry.term}, which ${rival.term} at line ${String(rival.rejectedLine)} rejects as well`,
        );
      } else {
        rejectedBy.set(key, entry);
      }
    }
  }
  return defects;
}

/** A term first, then an alias, then rejected wording; the first entry that holds the name wins. */
export function glossaryMatchOf(glossary: PuniGlossary, name: string): PuniGlossaryMatch {
  const key = termKeyOf(name);
  if (key === '') return { kind: 'unknown' };
  const { entries } = glossary;
  const entry = entries.find(({ term }) => termKeyOf(term) === key);
  if (entry !== undefined) return { kind: 'term', entry };
  for (const each of entries) {
    const alias = each.aliases.find((candidate) => termKeyOf(candidate) === key);
    if (alias !== undefined) return { kind: 'alias', entry: each, alias };
  }
  for (const each of entries) {
    const wording = each.rejected.find((candidate) => termKeyOf(candidate) === key);
    if (wording !== undefined) return { kind: 'rejected', entry: each, wording };
  }
  return { kind: 'unknown' };
}
