import {
  foldLabel,
  type PuniMarkdownDeclaration,
  type PuniMarkdownDestination,
  type PuniMarkdownLabel,
  type PuniMarkdownLine,
  readBlocks,
} from './markdown-blocks';

interface PuniMarkdownSpan {
  readonly code: string;
  readonly line: number;
  readonly link: number | undefined;
}

export interface PuniMarkdownLink {
  readonly destination: string;
  readonly line: number;
  readonly code: string | undefined;
}

export interface PuniMarkdownReading {
  readonly spans: readonly PuniMarkdownSpan[];
  readonly links: readonly PuniMarkdownLink[];
  /** One for each inline link and `[label]: destination` line; a reference link writes none of its own. */
  readonly destinations: readonly PuniMarkdownDestination[];
  /** Only the reference links whose label the text declares. */
  readonly references: readonly PuniMarkdownLabel[];
  /** The first of a label is the one its references resolve to. */
  readonly declarations: readonly PuniMarkdownDeclaration[];
  readonly codeLines: readonly PuniMarkdownLine[];
  readonly prose: readonly PuniMarkdownLine[];
}

export interface PuniMarkdownOptions {
  readonly frontMatter: 'skip' | 'prose';
  /** `prose` when left out. `skip` blanks them with spaces, so the other text keeps its offsets. */
  readonly linkDestinations?: 'skip' | 'prose';
  /** Rules versions 1 and 2 read HTML comments as `prose`. */
  readonly comments: 'skip' | 'prose';
}

const punctuation = /[!-/:-@[-`{-~]/u;

function readCode(
  text: string,
  start: number,
): { readonly end: number; readonly code: string | undefined } {
  let run = start;
  while (text[run] === '`') run += 1;
  const ticks = text.slice(start, run);
  let search = run;
  for (;;) {
    const closing = text.indexOf(ticks, search);
    if (closing === -1) return { end: run, code: undefined };
    if (text[closing + ticks.length] === '`') {
      search = closing + ticks.length;
      while (text[search] === '`') search += 1;
      continue;
    }
    const raw = text.slice(run, closing).replace(/\n/gu, ' ');
    const code = /^ .*[^ ].* $/u.test(raw) ? raw.slice(1, -1) : raw;
    return { end: closing + ticks.length, code };
  }
}

function findTextEnd(text: string, open: number): number {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    const char = text[at];
    if (char === '\\' && punctuation.test(text[at + 1] ?? '')) {
      at += 1;
    } else if (char === '`') {
      at = readCode(text, at).end - 1;
    } else if (char === '[') {
      depth += 1;
    } else if (char === ']') {
      depth -= 1;
      if (depth === 0) return at;
    }
  }
  return -1;
}

/** Anchored at a title's opening quote; it ends at the parenthesis that closes the link. */
const quotedTitle = /^(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*(?=\))/su;

function readDestination(
  text: string,
  open: number,
): { readonly end: number; readonly start: number; readonly destination: string } | undefined {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    const char = text[at];
    if (char === '\\') {
      at += 1;
      continue;
    }
    if (depth === 1 && /\s/u.test(text[at - 1] ?? '')) {
      const title = quotedTitle.exec(text.slice(at))?.[0];
      if (title !== undefined) {
        at += title.length - 1;
        continue;
      }
    }
    if (char === '(') depth += 1;
    if (char === ')') {
      depth -= 1;
      if (depth === 0) {
        const written = text.slice(open + 1, at);
        const inside = written.trim();
        const start = open + 1 + (written.length - written.trimStart().length);
        return inside.startsWith('<')
          ? { end: at + 1, start: start + 1, destination: inside.slice(1, inside.indexOf('>')) }
          : { end: at + 1, start, destination: inside.split(/\s+/u)[0] ?? '' };
      }
    }
  }
  return undefined;
}

type PuniMarkdownPlace = Pick<PuniMarkdownDestination, 'line' | 'column'>;

interface Found {
  readonly spans: PuniMarkdownSpan[];
  readonly links: PuniMarkdownLink[];
  readonly destinations: PuniMarkdownDestination[];
  readonly references: PuniMarkdownLabel[];
  readonly blanked: string[];
}

function readInline(
  text: string,
  offset: number,
  placeAt: (offset: number) => PuniMarkdownPlace,
  definitions: ReadonlyMap<string, string>,
  link: number | undefined,
  found: Found,
  options: PuniMarkdownOptions,
): void {
  const blank = (start: number, end: number): void => {
    for (let at = start; at < end; at += 1) {
      if (found.blanked[offset + at] !== '\n') found.blanked[offset + at] = ' ';
    }
  };
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (char === '\\' && punctuation.test(text[at + 1] ?? '')) {
      at += 1;
      continue;
    }
    if (options.comments === 'skip' && text.startsWith('<!--', at)) {
      const close = text.indexOf('-->', at + 4);
      const end = close === -1 ? text.length : close + 3;
      blank(at, end);
      at = end - 1;
      continue;
    }
    if (char === '`') {
      const { end, code } = readCode(text, at);
      if (code !== undefined) {
        found.spans.push({ code, line: placeAt(offset + at).line, link });
        blank(at, end);
      }
      at = end - 1;
      continue;
    }
    if (char !== '[') continue;
    const close = findTextEnd(text, at);
    if (close === -1) continue;
    const inner = text.slice(at + 1, close);
    let destination: string | undefined;
    let end = close + 1;
    if (text[close + 1] === '(') {
      const read = readDestination(text, close + 1);
      if (read !== undefined) {
        ({ destination, end } = read);
        found.destinations.push({ destination, ...placeAt(offset + read.start) });
      }
    } else {
      const reference = /^\[([^\]]*)\]/u.exec(text.slice(close + 1));
      const label = foldLabel(
        reference === null || reference[1] === '' ? inner : (reference[1] ?? ''),
      );
      destination = definitions.get(label);
      if (destination !== undefined) {
        found.references.push({ label, line: placeAt(offset + at).line });
      }
      if (reference !== null) end = close + 1 + reference[0].length;
    }
    if (destination === undefined) continue;
    const sole = /^\s*(`+)([^`]+)\1\s*$/u.exec(inner);
    found.links.push({
      destination,
      line: placeAt(offset + at).line,
      code: sole === null ? undefined : (sole[2] ?? '').trim(),
    });
    if (options.linkDestinations === 'skip') blank(close + 1, end);
    readInline(
      inner,
      offset + at + 1,
      placeAt,
      definitions,
      found.links.length - 1,
      found,
      options,
    );
    at = end - 1;
  }
}

/** Reads CommonMark closely enough to judge it, not exactly; an image is read as its link. */
export function readMarkdown(text: string, options: PuniMarkdownOptions): PuniMarkdownReading {
  const lines = text.split('\n');
  let first = 0;
  if (options.frontMatter === 'skip' && lines[0] === '---') {
    const close = lines.indexOf('---', 1);
    if (close !== -1) first = close + 1;
  }
  const definitions = new Map<string, string>();
  const { paragraphs, destinations, declarations, codeLines } = readBlocks(
    lines,
    first,
    definitions,
    options.comments,
  );
  const spans: PuniMarkdownSpan[] = [];
  const links: PuniMarkdownLink[] = [];
  const references: PuniMarkdownLabel[] = [];
  const prose: PuniMarkdownLine[] = [];
  for (const paragraph of paragraphs) {
    const joined = paragraph.map(({ text: line }) => line).join('\n');
    const starts: number[] = [];
    let position = 0;
    for (const { text: line } of paragraph) {
      starts.push(position);
      position += line.length + 1;
    }
    const placeAt = (offset: number): PuniMarkdownPlace => {
      let index = 0;
      while (index + 1 < starts.length && (starts[index + 1] ?? 0) <= offset) index += 1;
      return { line: paragraph[index]?.line ?? 0, column: offset - (starts[index] ?? 0) };
    };
    const found: Found = {
      spans,
      links,
      destinations,
      references,
      blanked: joined.split(''),
    };
    readInline(joined, 0, placeAt, definitions, undefined, found, options);
    for (const [index, line] of found.blanked.join('').split('\n').entries()) {
      prose.push({ text: line, line: paragraph[index]?.line ?? 0 });
    }
  }
  return { spans, links, destinations, references, declarations, codeLines, prose };
}

/** The title on a line of ATX Markdown, without the opening or closing hashes. */
export function headingTitle(line: string): string | undefined {
  return /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/u.exec(line)?.[1];
}

/** The anchor GitHub gives a heading of this text, before a repeat of it takes a `-1` suffix. */
export function slugHeading(heading: string): string {
  return heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replaceAll(' ', '-');
}

export function isMarkdown(path: string): boolean {
  return /\.(?:md|markdown|mdx)$/iu.test(path);
}
