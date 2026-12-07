import type { PuniChangedFile, PuniSourceSignature } from '@puni-monorepo/shared-checkout';
import type { PuniRuleBreach, PuniRepositoryRule, PuniRuleReading } from '../finding';

/** The line of a commit message that says a change needs no documentation, and why. */
const exemption = /^Docs: none - \S.*$/mu;

/** Whether the file at `path` is TypeScript, the only language the rule judges. */
function isTypeScript(path: string): boolean {
  return /\.[cm]?tsx?$/u.test(path);
}

/** Whether the file at `path` is one only tests read. */
function isTestFile(path: string): boolean {
  return /\.(?:test|test-host|check)\.[cm]?[jt]sx?$/u.test(path);
}

/** The paragraphs, list items and table rows of the Markdown `text`. */
function passagesOf(text = ''): readonly string[] {
  return text
    .split(/\n\s*\n|\n(?=\s*(?:[-*+]|\d+\.)\s)|\n(?=\|)/u)
    .map((passage) => passage.trim())
    .filter((passage) => passage !== '');
}

/** The passages of the pages of `files` that are new, changed or gone. */
function changedPassages(files: readonly PuniChangedFile[]): readonly string[] {
  return files
    .filter(({ path }) => path.endsWith('.md'))
    .flatMap(({ before, after }) => {
      const [old, now] = [passagesOf(before), passagesOf(after)];
      return [
        ...now.filter((passage) => !old.includes(passage)),
        ...old.filter((passage) => !now.includes(passage)),
      ];
    });
}

/** Whether `passage` names `name` as a whole word. */
function names(passage: string, name: string): boolean {
  const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`(?<![\\w$-])${escaped}(?![\\w$-])`, 'u').test(passage);
}

/** What `text` of the file at `path` offers; nothing where no reader reads it. */
function offers(
  { sources, registry }: PuniRuleReading,
  path: string,
  text: string,
): readonly PuniSourceSignature[] {
  return sources.readerOf(path, registry.rules)?.read(text).signatures ?? [];
}

/** Which time, from 0, `signatures` holds the name of its entry at `at`. */
const occurrence = (signatures: readonly PuniSourceSignature[], at: number): number =>
  signatures.slice(0, at).filter(({ name }) => name === signatures[at]?.name).length;

/** A name of something offered, and the other names it is known by. */
interface Named {
  readonly name: string;
  readonly aliases: readonly string[];
}

/** `signature` by its names, with `more` aliases. */
const namedOf = (
  { name, aliases = [] }: PuniSourceSignature,
  more: readonly string[] = [],
): Named => ({
  name,
  aliases: [...new Set([...aliases, ...more])],
});

/**
 * What `now` offers otherwise than `old`, without other documentation of its own, by its names.
 * Where a name is offered more than once, each is held against the one offered as many times
 * before it.
 */
function undocumented(
  old: readonly PuniSourceSignature[],
  now: readonly PuniSourceSignature[],
): readonly Named[] {
  const changed = old.flatMap((was, at) => {
    const nth = occurrence(old, at);
    const is = now.find(({ name }, there) => name === was.name && occurrence(now, there) === nth);
    if (is === undefined) return was.name.startsWith('-') ? [namedOf(was)] : [];
    return is.signature !== was.signature && (is.doc === was.doc || is.doc.trim() === '')
      ? [namedOf(was, is.aliases)]
      : [];
  });
  const added = now.filter(
    ({ name, doc }, at) =>
      name.startsWith('-') &&
      doc.trim() === '' &&
      old.filter((was) => was.name === name).length <= occurrence(now, at),
  );
  return [...changed, ...added.map((is) => namedOf(is))];
}

/**
 * Each name `files` change without other documentation of their own, with the path it is found
 * at. A file that stays is judged against each version a parent held, and a name counts only
 * where every one finds it: a merge brings its parents' changes, judged in their own commits. The
 * files that are new or gone are judged together, as one, so that a moved declaration is judged
 * where it went and a gone command file loses its options.
 */
function undocumentedIn(
  reading: PuniRuleReading,
  files: readonly PuniChangedFile[],
): readonly (Named & { readonly path: string })[] {
  const judged = files.filter(({ path }) => isTypeScript(path) && !isTestFile(path));
  const versionsOf = ({ before, others = [] }: PuniChangedFile) =>
    [before, ...others].filter((text) => text !== undefined);
  const stays = judged.filter((file) => file.after !== undefined && versionsOf(file).length > 0);
  const kept = stays.flatMap((file) => {
    const now = offers(reading, file.path, file.after ?? '');
    const [first = [], ...rest] = versionsOf(file).map((text) =>
      undocumented(offers(reading, file.path, text), now),
    );
    return first
      .filter(({ name }) => rest.every((others) => others.some((other) => other.name === name)))
      .map((named) => ({ ...named, path: file.path }));
  });
  const moved = judged.filter((file) => !stays.includes(file));
  const gone = moved.flatMap(({ path, before }) =>
    before === undefined ? [] : offers(reading, path, before).map((each) => ({ ...each, path })),
  );
  const made = moved.flatMap(({ path, after }) =>
    after === undefined ? [] : offers(reading, path, after).map((each) => ({ ...each, path })),
  );
  const pathOf = (name: string) =>
    (made.find((each) => each.name === name) ?? gone.find((each) => each.name === name))?.path ??
    '.';
  return [
    ...kept,
    ...undocumented(gone, made).map((named) => ({ ...named, path: pathOf(named.name) })),
  ];
}

/**
 * A commit that changes the declared type of an exported TypeScript declaration, or an option of a command,
 * changes its documentation too: its JSDoc or description, or a passage of a page that names it.
 * A commit that says `Docs: none - reason` on a line of its message is let through. Each commit is
 * judged by itself, what a merge brings by the commits it brings, and a merge by what it changes
 * against every parent. It cannot tell a true line from a touched one.
 */
export const requireChangedDocs: PuniRepositoryRule = {
  id: 'changes.docs',
  since: 8,
  remedy:
    'change its JSDoc or description, or the passage of a page that names it, in the same commit; or say `Docs: none - <reason>` on a line of the commit message',
  judge(reading): readonly PuniRuleBreach[] {
    const { change } = reading;
    if (change === undefined || exemption.test(change.message)) return [];
    const passages = changedPassages(change.files);
    return undocumentedIn(reading, change.files)
      .filter(
        ({ name, aliases }) =>
          !passages.some((passage) => [name, ...aliases].some((each) => names(passage, each))),
      )
      .map(({ path, name }) => ({ path, message: `changes ${name} and not its documentation` }));
  },
};
