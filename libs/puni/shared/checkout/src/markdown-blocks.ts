export interface PuniMarkdownLine {
  readonly text: string;
  readonly line: number;
}

/** Where a destination is written, so that a caller can replace it in place. */
export interface PuniMarkdownDestination {
  readonly destination: string;
  readonly line: number;
  /** Counted from 0, in UTF-16 units of the line; angle brackets around the destination are outside it. */
  readonly column: number;
}

/** `label` is folded, so that equal labels match. */
export interface PuniMarkdownLabel {
  readonly label: string;
  readonly line: number;
}

export interface PuniMarkdownDeclaration extends PuniMarkdownLabel {
  /** On one line, also when the destination is written on the line after the label. */
  readonly text: string;
}

export function foldLabel(label: string): string {
  return label.trim().replace(/\s+/gu, ' ').toUpperCase().toLowerCase();
}

const fenceOpener = /^(\s*)(`{3,}|~{3,})(.*)$/u;
const listItem = /^(\s*)(?:[-*+]|\d{1,9}[.)])(\s+|$)/u;
const definition = /^ {0,3}\[([^\]^][^\]]*)\]:\s*<?([^\s>]+)>?(?:\s+.*)?$/u;
const labelAlone = /^ {0,3}\[[^\]^][^\]]*\]:\s*$/u;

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

export function readBlocks(
  lines: readonly string[],
  first: number,
  definitions: Map<string, string>,
  comments: 'skip' | 'prose',
): {
  readonly paragraphs: Paragraph[];
  readonly destinations: PuniMarkdownDestination[];
  readonly declarations: PuniMarkdownDeclaration[];
  readonly codeLines: PuniMarkdownLine[];
} {
  const paragraphs: Paragraph[] = [];
  const declarations: PuniMarkdownDeclaration[] = [];
  const destinations: PuniMarkdownDestination[] = [];
  const codeLines: PuniMarkdownLine[] = [];
  let current: PuniMarkdownLine[] = [];
  let fence:
    | {
        readonly char: string;
        readonly length: number;
        readonly quoteDepth: number;
        readonly base: number;
      }
    | undefined;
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
      const inItem =
        fenced !== undefined && (fenced.trim() === '' || indentOf(fenced) >= fence.base);
      if (inItem) {
        const closing = /^ {0,3}(`{3,}|~{3,})\s*$/u.exec(dropIndent(fenced, fence.base))?.[1];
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
    const listMarker = bullet !== null && indent - base <= 3 ? bullet[0] : undefined;
    const opener = fenceOpener.exec(
      quoted ?? (listMarker === undefined ? text : text.slice(listMarker.length)),
    );
    const marker = opener?.[2] ?? '';
    if (
      opener !== null &&
      (quoted !== undefined
        ? indentOf(quoted)
        : listMarker === undefined
          ? indent - base
          : indentOf(opener[1] ?? '')) <= 3 &&
      !(marker.startsWith('`') && (opener[3] ?? '').includes('`'))
    ) {
      flush();
      if (listMarker !== undefined) listIndent = listMarker.length;
      fence = {
        char: marker[0] ?? '`',
        length: marker.length,
        quoteDepth,
        base: quoted === undefined ? (listMarker?.length ?? base) : 0,
      };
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
    const opening = dropIndent(text, base);
    const wrapped =
      current.length === 0 && labelAlone.test(opening) ? (lines[at + 1] ?? '') : undefined;
    const declared =
      wrapped === undefined ? opening.trim() : `${opening.trim()} ${wrapped.trim()}`.trim();
    const defined =
      current.length === 0 && indentOf(opening) <= 3 ? definition.exec(declared) : null;
    if (defined !== null) {
      const destination = defined[2] ?? '';
      const label = foldLabel(defined[1] ?? '');
      if (!definitions.has(label)) definitions.set(label, destination);
      declarations.push({ label, line, text: declared });
      if (wrapped === undefined) {
        const column = text.indexOf(destination, text.indexOf(']:') + 2);
        destinations.push({ destination, line, column });
      } else {
        destinations.push({ destination, line: line + 1, column: wrapped.indexOf(destination) });
        at += 1;
      }
      continue;
    }
    current.push({ text, line });
  }
  flush();
  return { paragraphs, destinations, declarations, codeLines };
}
