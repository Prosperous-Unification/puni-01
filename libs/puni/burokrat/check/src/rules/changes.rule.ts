import type { PuniChangedFile, PuniSourceOffering } from '@puni-monorepo/shared-checkout';
import type { PuniRuleBreach, PuniRepositoryRule, PuniRuleReading } from '../finding';

const exemption = /^Docs: none - \S.*$/mu;

function isTypeScript(path: string): boolean {
  return /\.[cm]?tsx?$/u.test(path);
}

function isTestFile(path: string): boolean {
  return /\.(?:test|test-host|check)\.[cm]?[jt]sx?$/u.test(path);
}

function passagesOf(text = ''): readonly string[] {
  return text
    .split(/\n\s*\n|\n(?=\s*(?:[-*+]|\d+\.)\s)|\n(?=\|)/u)
    .map((passage) => passage.trim())
    .filter((passage) => passage !== '');
}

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

function names(passage: string, name: string): boolean {
  const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`(?<![\\w$-])${escaped}(?![\\w$-])`, 'u').test(passage);
}

function offers(
  { sources, registry }: PuniRuleReading,
  path: string,
  text: string,
): readonly PuniSourceOffering[] {
  return sources.readerOf(path, registry.rulesVersion)?.read(text).signatures ?? [];
}

const occurrence = (signatures: readonly PuniSourceOffering[], at: number): number =>
  signatures.slice(0, at).filter(({ name }) => name === signatures[at]?.name).length;

interface Named {
  readonly name: string;
  readonly aliases: readonly string[];
}

const namedOf = (
  { name, aliases = [] }: PuniSourceOffering,
  more: readonly string[] = [],
): Named => ({
  name,
  aliases: [...new Set([...aliases, ...more])],
});

function undocumented(
  old: readonly PuniSourceOffering[],
  now: readonly PuniSourceOffering[],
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

/** A name counts only where every parent finds it: a merge brings changes judged in their own commits. */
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

/** It cannot tell a true line from a touched one. */
export const requireChangedDocs: PuniRepositoryRule = {
  id: 'changes.docs',
  since: 8,
  remedy:
    'change its JSDoc or description, or the passage of a page that names it, in the same commit; or say `Docs: none - <reason>` on a line of the commit message',
  judge(reading): readonly PuniRuleBreach[] {
    const change = reading.commit?.readChange();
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
