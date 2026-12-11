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

export interface PuniMarkdownReading {
  readonly spans: readonly PuniMarkdownSpan[];
  readonly links: readonly PuniMarkdownLink[];
  readonly codeLines: readonly PuniMarkdownLine[];
  readonly prose: readonly PuniMarkdownLine[];
}

/** Rules versions 1 and 2 read HTML comments as `prose`. */
/** Skipping link destinations retains source offsets in the returned prose. */
export interface PuniMarkdownOptions {
  readonly frontMatter: 'skip' | 'prose';
  readonly linkDestinations?: 'skip' | 'prose';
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

type Paragraph = readonly PuniMarkdownLine[];

function readBlocks(
  lines: readonly string[],
  first: number,
  definitions: Map<string, string>,
  comments: PuniMarkdownOptions['comments'],
): { readonly paragraphs: Paragraph[]; readonly codeLines: PuniMarkdownLine[] } {
  const paragraphs: Paragraph[] = [];
  const codeLines: PuniMarkdownLine[] = [];
  let current: PuniMarkdownLine[] = [];
  let fence: { readonly char: string; readonly length: number } | undefined;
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
      const closing = /^\s*(`{3,}|~{3,})\s*$/u.exec(text)?.[1];
      if (closing?.[0] === fence.char && closing.length >= fence.length) fence = undefined;
      else codeLines.push({ text, line });
      continue;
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
    const opener = fenceOpener.exec(text);
    const marker = opener?.[2] ?? '';
    if (
      opener !== null &&
      indent - base <= 3 &&
      !(marker.startsWith('`') && (opener[3] ?? '').includes('`'))
    ) {
      flush();
      fence = { char: marker[0] ?? '`', length: marker.length };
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
      definitions.set(foldLabel(defined[1] ?? ''), defined[2] ?? '');
      continue;
    }
    current.push({ text, line });
  }
  flush();
  return { paragraphs, codeLines };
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

function readDestination(
  text: string,
  open: number,
): { readonly end: number; readonly destination: string } | undefined {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    const char = text[at];
    if (char === '\\') {
      at += 1;
      continue;
    }
    if (char === '(') depth += 1;
    if (char === ')') {
      depth -= 1;
      if (depth === 0) {
        const inside = text.slice(open + 1, at).trim();
        const destination = inside.startsWith('<')
          ? inside.slice(1, inside.indexOf('>'))
          : (inside.split(/\s+/u)[0] ?? '');
        return { end: at + 1, destination };
      }
    }
  }
  return undefined;
}

interface Found {
  readonly spans: PuniMarkdownSpan[];
  readonly links: PuniMarkdownLink[];
  readonly blanked: string[];
}

function readInline(
  text: string,
  offset: number,
  lineAt: (offset: number) => number,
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
        found.spans.push({ code, line: lineAt(offset + at), link });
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
      if (read !== undefined) ({ destination, end } = read);
    } else {
      const reference = /^\[([^\]]*)\]/u.exec(text.slice(close + 1));
      const label = reference === null || reference[1] === '' ? inner : (reference[1] ?? '');
      destination = definitions.get(foldLabel(label));
      if (reference !== null) end = close + 1 + reference[0].length;
    }
    if (destination === undefined) continue;
    const sole = /^\s*(`+)([^`]+)\1\s*$/u.exec(inner);
    found.links.push({
      destination,
      line: lineAt(offset + at),
      code: sole === null ? undefined : (sole[2] ?? '').trim(),
    });
    if (options.linkDestinations === 'skip') blank(close + 1, end);
    readInline(inner, offset + at + 1, lineAt, definitions, found.links.length - 1, found, options);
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
  const { paragraphs, codeLines } = readBlocks(lines, first, definitions, options.comments);
  const spans: PuniMarkdownSpan[] = [];
  const links: PuniMarkdownLink[] = [];
  const prose: PuniMarkdownLine[] = [];
  for (const paragraph of paragraphs) {
    const joined = paragraph.map(({ text: line }) => line).join('\n');
    const starts: number[] = [];
    let position = 0;
    for (const { text: line } of paragraph) {
      starts.push(position);
      position += line.length + 1;
    }
    const lineAt = (offset: number): number => {
      let index = 0;
      while (index + 1 < starts.length && (starts[index + 1] ?? 0) <= offset) index += 1;
      return paragraph[index]?.line ?? 0;
    };
    const found: Found = { spans, links, blanked: joined.split('') };
    readInline(joined, 0, lineAt, definitions, undefined, found, options);
    for (const [index, line] of found.blanked.join('').split('\n').entries()) {
      prose.push({ text: line, line: paragraph[index]?.line ?? 0 });
    }
  }
  return { spans, links, codeLines, prose };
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
