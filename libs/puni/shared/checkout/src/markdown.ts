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

export interface PuniMarkdownLine {
  readonly text: string;
  readonly line: number;
}

/** Where a destination is written, so that a caller can replace it in place. */
interface PuniMarkdownDestination {
  readonly destination: string;
  readonly line: number;
  /** Counted from 0, in UTF-16 units of the line; angle brackets around the destination are outside it. */
  readonly column: number;
}

/** A reference link's label, or that of a `[label]: destination` line, folded so that equal labels match. */
interface PuniMarkdownLabel {
  readonly label: string;
  readonly line: number;
}

export interface PuniMarkdownReading {
  readonly spans: readonly PuniMarkdownSpan[];
  readonly links: readonly PuniMarkdownLink[];
  /** One for each inline link and `[label]: destination` line; a reference link writes none of its own. */
  readonly destinations: readonly PuniMarkdownDestination[];
  /** Only the reference links whose label the text declares. */
  readonly references: readonly PuniMarkdownLabel[];
  readonly declarations: readonly PuniMarkdownLabel[];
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

function foldLabel(label: string): string {
  return label.trim().replace(/\s+/gu, ' ').toUpperCase().toLowerCase();
}

const fenceOpener = /^(\s*)(`{3,}|~{3,})(.*)$/u;
const listItem = /^(\s*)(?:[-*+]|\d{1,9}[.)])(\s+|$)/u;
const definition = /^ {0,3}\[([^\]^][^\]]*)\]:\s*<?([^\s>]+)>?(?:\s+.*)?$/u;
const punctuation = /[!-/:-@[-`{-~]/u;

/** A tab counts four spaces. */
function indentOf(line: string): number {
  let width = 0;
  for (const char of line) {
    if (char === ' ') width += 1;
    else if (char === '\t') width += 4;
    else break;
  }
  return width;
}

function dropIndent(line: string, columns: number): string {
  let width = 0;
  let at = 0;
  while (at < line.length && width < columns) {
    width += line[at] === '\t' ? 4 : 1;
    at += 1;
  }
  return line.slice(at);
}

function quoteDepthOf(line: string): number {
  return /^(?: {0,3}>)*/u.exec(line)?.[0].replaceAll(' ', '').length ?? 0;
}

/** The line without `depth` block quote markers, or undefined when it has fewer: the quote ended before it. */
function insideQuote(line: string, depth: number): string | undefined {
  let rest = line;
  for (let left = depth; left > 0; left -= 1) {
    const marker = /^\s*> ?/u.exec(rest);
    if (marker === null) return undefined;
    rest = rest.slice(marker[0].length);
  }
  return rest;
}

type Paragraph = readonly PuniMarkdownLine[];

function readBlocks(
  lines: readonly string[],
  first: number,
  definitions: Map<string, string>,
  comments: PuniMarkdownOptions['comments'],
): {
  readonly paragraphs: Paragraph[];
  readonly destinations: PuniMarkdownDestination[];
  readonly declarations: PuniMarkdownLabel[];
  readonly codeLines: PuniMarkdownLine[];
} {
  const paragraphs: Paragraph[] = [];
  const declarations: PuniMarkdownLabel[] = [];
  const destinations: PuniMarkdownDestination[] = [];
  const codeLines: PuniMarkdownLine[] = [];
  let current: PuniMarkdownLine[] = [];
  let fence:
    { readonly char: string; readonly length: number; readonly quoteDepth: number } | undefined;
  let listIndent: number | undefined;
  let inComment = false;
  const flush = (): void => {
    if (current.length > 0) paragraphs.push(current);
    current = [];
  };
  for (let at = first; at < lines.length; at += 1) {
    const text = lines[at] ?? '';
    const line = at + 1;
    if (fence !== undefined) {
      const fenced = insideQuote(text, fence.quoteDepth);
      if (fenced !== undefined) {
        const closing = /^\s*(`{3,}|~{3,})\s*$/u.exec(fenced)?.[1];
        if (closing?.[0] === fence.char && closing.length >= fence.length) fence = undefined;
        else codeLines.push({ text, line });
        continue;
      }
      fence = undefined;
    }
    if (inComment) {
      if (text.includes('-->')) inComment = false;
      continue;
    }
    if (text.trim() === '') {
      flush();
      continue;
    }
    const indent = indentOf(text);
    const bullet = listItem.exec(text);
    if (
      listIndent !== undefined &&
      indent < listIndent &&
      bullet === null &&
      current.length === 0
    ) {
      listIndent = undefined;
    }
    const base = listIndent !== undefined && indent >= listIndent ? listIndent : 0;
    const outsideQuote = dropIndent(text, base);
    const quoteDepth = quoteDepthOf(outsideQuote);
    const quoted = quoteDepth === 0 ? undefined : insideQuote(outsideQuote, quoteDepth);
    const opener = fenceOpener.exec(quoted ?? text);
    const marker = opener?.[2] ?? '';
    if (
      opener !== null &&
      (quoted === undefined ? indent - base : indentOf(quoted)) <= 3 &&
      !(marker.startsWith('`') && (opener[3] ?? '').includes('`'))
    ) {
      flush();
      fence = { char: marker[0] ?? '`', length: marker.length, quoteDepth };
      continue;
    }
    if (indent - base >= 4 && current.length === 0) {
      codeLines.push({ text, line });
      continue;
    }
    if (comments === 'skip' && current.length === 0 && text.trimStart().startsWith('<!--')) {
      inComment = !text.includes('-->');
      continue;
    }
    if (bullet !== null) {
      flush();
      listIndent = bullet[0].length;
    }
    const defined = current.length === 0 ? definition.exec(dropIndent(text, base)) : null;
    if (defined !== null) {
      const destination = defined[2] ?? '';
      const label = foldLabel(defined[1] ?? '');
      definitions.set(label, destination);
      declarations.push({ label, line });
      const column = text.indexOf(destination, text.indexOf(']:') + 2);
      destinations.push({ destination, line, column });
      continue;
    }
    current.push({ text, line });
  }
  flush();
  return { paragraphs, destinations, declarations, codeLines };
}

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
