import { type PuniDocComment, readMarkdown } from '@puni-monorepo/shared-checkout';
import type ts from 'typescript';
import type { PuniTypescriptModule } from './declarations';

function cleanComment(raw: string): { readonly text: string; readonly dropped: number } {
  const lines = raw
    .slice(3, -2)
    .split('\n')
    .map((line, at) => (at === 0 ? line.trim() : line.replace(/^\s*\* ?/u, '').trimEnd()));
  while (lines.at(-1) === '') lines.pop();
  let dropped = 0;
  while (lines[0] === '') {
    lines.shift();
    dropped += 1;
  }
  return { text: lines.join('\n'), dropped };
}

/** Walked without recursion, so a deeply nested expression cannot exhaust the stack. */
export function listNodes(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
): { readonly nodes: ts.Node[]; readonly parents: ReadonlyMap<ts.Node, ts.Node> } {
  const nodes: ts.Node[] = [];
  const parents = new Map<ts.Node, ts.Node>();
  const stack: ts.Node[] = [file];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    nodes.push(node);
    const children: ts.Node[] = [];
    compiler.forEachChild(node, (child) => {
      children.push(child);
    });
    for (let at = children.length - 1; at >= 0; at -= 1) {
      const child = children[at];
      if (child === undefined) continue;
      parents.set(child, node);
      stack.push(child);
    }
  }
  return { nodes, parents };
}

export interface PuniHostedComment {
  readonly comment: PuniDocComment;
  readonly host: ts.Node;
}

export function findDocComments(
  compiler: PuniTypescriptModule,
  file: ts.SourceFile,
  nodes: readonly ts.Node[],
): PuniHostedComment[] {
  const text = file.text;
  const seen = new Set<number>();
  const comments: PuniHostedComment[] = [];
  for (const node of nodes) {
    if (node === file || compiler.isJsxText(node)) continue;
    for (const range of compiler.getLeadingCommentRanges(text, node.pos) ?? []) {
      if (seen.has(range.pos) || range.kind !== compiler.SyntaxKind.MultiLineCommentTrivia) {
        continue;
      }
      seen.add(range.pos);
      const raw = text.slice(range.pos, range.end);
      if (!raw.startsWith('/**') || raw === '/**/') continue;
      const opening = file.getLineAndCharacterOfPosition(range.pos).line + 1;
      const { text: cleaned, dropped } = cleanComment(raw);
      comments.push({ comment: { line: opening + dropped, text: cleaned }, host: node });
    }
  }
  return comments.sort((left, right) => left.comment.line - right.comment.line);
}

function blankCode(text: string): string {
  const lines = text.split('\n').map(() => '');
  for (const { text: prose, line } of readMarkdown(text, { frontMatter: 'prose', comments: 'skip' })
    .prose)
    lines[line - 1] = prose;
  return lines.join('\n');
}

export interface PuniDocCommentLinkTag {
  readonly target: string;
  /** 0-based, within the comment's text. */
  readonly offset: number;
}

export function listLinkTags(text: string): PuniDocCommentLinkTag[] {
  const blanked = blankCode(text);
  return [...blanked.matchAll(/\{@link(?:code|plain)?\s+([^\s|}]+)/gu)].map((match) => ({
    target: match[1] ?? '',
    offset: blanked.slice(0, match.index).split('\n').length - 1,
  }));
}
