import type { ChangedFile, SourceSignature } from '@puni-monorepo/shared-checkout';
import type { Breach, Rule, RuleReading } from '../finding';

/** The line of a commit message that says a change needs no documentation, and why. */
const exemption = /^Docs: none - \S.*$/mu;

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
function changedPassages(files: readonly ChangedFile[]): readonly string[] {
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
  { sources, registry }: RuleReading,
  path: string,
  text: string,
): readonly SourceSignature[] {
  return sources.readerOf(path, registry.rules)?.read(text).signatures ?? [];
}

/** What `file` offers otherwise than before, without other documentation of its own. */
function undocumented(reading: RuleReading, { path, before, after }: ChangedFile): string[] {
  if (before === undefined || after === undefined || isTestFile(path)) return [];
  const [old, now] = [offers(reading, path, before), offers(reading, path, after)];
  const changed = old.flatMap((was) => {
    const is = now.find(({ name }) => name === was.name);
    if (is === undefined) return was.name.startsWith('-') ? [was.name] : [];
    return is.signature !== was.signature && (is.doc === was.doc || is.doc.trim() === '')
      ? [was.name]
      : [];
  });
  const added = now.filter(
    ({ name, doc }) =>
      name.startsWith('-') && doc.trim() === '' && !old.some((was) => was.name === name),
  );
  return [...changed, ...added.map(({ name }) => name)];
}

/**
 * A commit that changes the declared type of an exported declaration, or an option of a command,
 * changes its documentation too: its JSDoc or description, or a passage of a page that names it.
 * A commit that says `Docs: none - reason` on a line of its message is let through. Each commit is
 * judged by itself, what a merge brings by the commits it brings. It cannot tell a true line from a
 * touched one.
 */
export const requireChangedDocs: Rule = {
  id: 'changes.docs',
  since: 8,
  remedy:
    'change its JSDoc or description, or the passage of a page that names it, in the same commit; or say `Docs: none - <reason>` on a line of the commit message',
  judge(reading): readonly Breach[] {
    const { change } = reading;
    if (change === undefined || exemption.test(change.message)) return [];
    const passages = changedPassages(change.files);
    return change.files.flatMap((file) =>
      undocumented(reading, file)
        .filter((name) => !passages.some((passage) => names(passage, name)))
        .map((name) => ({
          path: file.path,
          message: `changes ${name} and not its documentation`,
        })),
    );
  },
};
