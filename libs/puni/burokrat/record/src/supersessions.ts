import { posix } from 'node:path';
import { parseFrontMatter } from '@puni-monorepo/shared-checkout';
import { listSuperseded, nameRecord } from '@puni-monorepo/shared-records';

/** One side of a supersession: the record whose front matter names it, and the other one. */
interface Side {
  readonly path: string;
  readonly other: string;
}

/**
 * The records superseded, by path, as the front matter of `records` says from either side, and what
 * is wrong with a supersession of or by a listed record: that only one of its two records names it.
 * Front matter that cannot be read names none.
 */
export function readSupersessions(
  records: readonly { readonly path: string; readonly text: string; readonly isListed: boolean }[],
): { readonly superseded: ReadonlySet<string>; readonly problems: readonly string[] } {
  const linkOf = (newer: string, older: string) => JSON.stringify([newer, older]);
  const fromNewer = new Map<string, Side>();
  const fromOlder = new Map<string, Side>();
  const listed = new Set(records.filter(({ isListed }) => isListed).map(({ path }) => path));
  for (const { path, text } of records) {
    const frontMatter = parseFrontMatter(text);
    for (const { key, value } of 'fields' in frontMatter ? frontMatter.fields : []) {
      if (key === 'supersedes') {
        for (const named of listSuperseded(value)) {
          const other = nameRecord(posix.normalize(named));
          fromNewer.set(linkOf(path, other), { path, other });
        }
      } else if (key === 'superseded-by') {
        const other = nameRecord(posix.normalize(value));
        fromOlder.set(linkOf(other, path), { path, other });
      }
    }
  }
  const oneSided = (
    says: string,
    sides: ReadonlyMap<string, Side>,
    answers: ReadonlyMap<string, Side>,
    answer: string,
  ) =>
    [...sides].flatMap(([link, { path, other }]) =>
      answers.has(link) || (!listed.has(path) && !listed.has(other))
        ? []
        : [`${path} ${says} ${other}, which does not say ${answer}: ${path}`],
    );
  return {
    superseded: new Set([
      ...[...fromNewer.values()].map(({ other }) => other),
      ...[...fromOlder.values()].map(({ path }) => path),
    ]),
    problems: [
      ...oneSided('supersedes', fromNewer, fromOlder, 'superseded-by'),
      ...oneSided('superseded-by', fromOlder, fromNewer, 'supersedes'),
    ],
  };
}
