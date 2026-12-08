import { posix } from 'node:path';
import { leavesRoot, type PuniMarkdownOptions, readMarkdown } from '@puni-monorepo/shared-checkout';
import { splitFences } from './docs';

/** Rules versions 1 and 2 read front matter and HTML comments as prose; later pins keep that so they read no less. */
export const readAsBefore: PuniMarkdownOptions = { frontMatter: 'prose', comments: 'prose' };

export interface PuniLinkTarget {
  readonly target: string;
  readonly fragment: string | undefined;
}

function readLinkTarget(raw: string): PuniLinkTarget {
  const hash = raw.indexOf('#');
  const beforeHash = hash === -1 ? raw : raw.slice(0, hash);
  return {
    target: beforeHash.split('?')[0] ?? '',
    fragment: hash === -1 ? undefined : raw.slice(hash + 1),
  };
}

export function listLinkTargets(text: string): PuniLinkTarget[] {
  return splitFences(text).prose.flatMap((line) =>
    [...line.matchAll(/\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/gu)].map((link) =>
      readLinkTarget(link[1] ?? ''),
    ),
  );
}

export function listReadLinkTargets(text: string): PuniLinkTarget[] {
  return readMarkdown(text, readAsBefore).links.map(({ destination }) =>
    readLinkTarget(destination),
  );
}

export function resolveTarget(path: string, target: string): string | undefined {
  if (target === '' || /^[A-Za-z][\w+.-]*:/u.test(target)) return undefined;
  const resolved = posix.normalize(posix.join(posix.dirname(path), target));
  return leavesRoot(resolved) ? undefined : resolved;
}

export function slugHeading(heading: string): string {
  return heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replaceAll(' ', '-');
}

function anchorHeadings(lines: readonly string[]): ReadonlySet<string> {
  const anchors = new Set<string>();
  const seen = new Map<string, number>();
  for (const line of lines) {
    const heading = /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/u.exec(line)?.[1];
    if (heading === undefined) continue;
    const slug = slugHeading(heading);
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    anchors.add(count === 0 ? slug : `${slug}-${String(count)}`);
  }
  return anchors;
}

export function listAnchors(text: string): ReadonlySet<string> {
  return anchorHeadings(splitFences(text).prose);
}

export function listReadAnchors(text: string): ReadonlySet<string> {
  const code = new Set(readMarkdown(text, readAsBefore).codeLines.map(({ line }) => line));
  return anchorHeadings(text.split('\n').filter((_, at) => !code.has(at + 1)));
}
