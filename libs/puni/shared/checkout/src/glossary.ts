import { headingTitle, type PuniMarkdownLine, readMarkdown, slugHeading } from './markdown';

/** Where a system-state repository keeps its glossary; one without the file keeps none and has opted out. */
export const glossaryPath = 'wiki/concepts/glossary.md';

export const glossaryRemedy = `give each entry of ${glossaryPath} a plain term as its ## heading and a definition, and list in its "- Aliases:" and "- Rejected:" lines only names no other entry holds`;

export interface PuniGlossaryEntry {
  readonly term: string;
  readonly anchor: string;
  readonly line: number;
  /** As written, links relative to the glossary; no blank line opens or closes it. */
  readonly definition: readonly string[];
  readonly aliases: readonly string[];
  /** Wording that only ever means this term: wiki prose writing it is a finding of `glossary.wording`. */
  readonly rejected: readonly string[];
}

interface PuniGlossaryDefect {
  readonly line: number;
  readonly message: string;
}

export interface PuniGlossary {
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

const entryHeading = /^ {0,3}##[ \t]/u;
const fieldLine = /^- (Aliases|Rejected):(.*)$/u;
const plainTerm = /^[\p{L}\p{N}](?:[\p{L}\p{N} '’-]*[\p{L}\p{N}])?$/u;

type PuniFieldLabel = 'Aliases' | 'Rejected';

interface PuniEntryDraft {
  readonly term: string;
  readonly anchor: string;
  readonly line: number;
  readonly body: PuniMarkdownLine[];
  readonly fields: Map<PuniFieldLabel, readonly string[]>;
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

/** The entries in page order, each `## ` heading one, and every defect of their structure and names. */
export function readGlossary(text: string): PuniGlossary {
  const lines = text.split('\n');
  const markdown = readMarkdown(text, { frontMatter: 'skip', comments: 'skip' });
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
    const current = drafts.at(-1);
    if (!proseLines.has(line)) {
      current?.body.push({ text: written, line });
      continue;
    }
    const heading = headingTitle(written);
    if (heading !== undefined) {
      const anchor = slugHeading(heading);
      if (entryHeading.test(written)) {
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
        drafts.push({ term: heading, anchor, line, body: [], fields: new Map() });
        continue;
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
    current.fields.set(
      label,
      names.filter((name) => termKeyOf(name) !== ''),
    );
  }
  const entries = drafts.map(({ term, anchor, line, body, fields }): PuniGlossaryEntry => {
    if (!body.some((piece) => definitionLines.has(piece.line))) {
      report(line, `defines ${term} with no text`);
    }
    return {
      term,
      anchor,
      line,
      definition: withoutBlankEnds(body.map(({ text: written }) => written)),
      aliases: fields.get('Aliases') ?? [],
      rejected: fields.get('Rejected') ?? [],
    };
  });
  defects.push(...nameDefectsOf(entries));
  return { entries, defects: defects.sort((left, right) => left.line - right.line), fieldLines };
}

interface PuniNameHolder {
  readonly entry: PuniGlossaryEntry;
  readonly role: 'term' | 'alias';
}

function holderDescription({ entry, role }: PuniNameHolder): string {
  return role === 'term'
    ? `${entry.term} at line ${String(entry.line)}`
    : `an alias of ${entry.term} at line ${String(entry.line)}`;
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
        report(entry.line, `gives ${entry.term} the alias ${alias}, which it already names`);
      } else {
        report(
          entry.line,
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
          entry.line,
          `rejects ${wording} for ${entry.term}, but ${holderDescription(holder)} names it`,
        );
      } else if (rival !== undefined) {
        report(
          entry.line,
          `rejects ${wording} for ${entry.term}, which ${rival.term} at line ${String(rival.line)} rejects as well`,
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
