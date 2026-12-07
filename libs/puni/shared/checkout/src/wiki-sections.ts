import { posix } from 'node:path';

export interface PuniWikiSection {
  readonly directory: string;
  readonly heading: string;
  readonly purpose: string;
}

export const wikiSections: readonly PuniWikiSection[] = [
  {
    directory: 'concepts',
    heading: 'Concepts',
    purpose: 'what the whole repository obeys and why, where no check, type or JSDoc can say it',
  },
  {
    directory: 'how-to',
    heading: 'How to',
    purpose: 'a task that spans the repository, as ordered steps',
  },
];

export function pageSectionOf(
  path: string,
):
  | { readonly kind: 'root' }
  | { readonly kind: 'section'; readonly section: PuniWikiSection }
  | { readonly kind: 'unplaced'; readonly directory: string } {
  const directory = posix.dirname(posix.relative('wiki', path));
  if (directory === '.') return { kind: 'root' };
  const section = wikiSections.find((candidate) => candidate.directory === directory);
  return section === undefined ? { kind: 'unplaced', directory } : { kind: 'section', section };
}
