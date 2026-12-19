import { getDocPageSync, isDocEntryHidden } from '@optique/core';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { puniCommandBindings } from './main';
import { readExamples, readInvocation } from '@puni-monorepo/shared-command';
import { puniProgram } from './root-parser';

const root = new URL('../../../../', import.meta.url).pathname;

/** Each command, option and argument of the puni tree whose help entry has no description. */
function undescribedEntries(path: readonly string[] = []): string[] {
  const page = getDocPageSync(puniProgram.parser, [...path]);
  if (page === undefined) return [`puni ${path.join(' ')} has no help page`];
  return page.sections
    .flatMap((section) => section.entries)
    .filter((entry) => !isDocEntryHidden(entry))
    .flatMap((entry) => {
      const { term } = entry;
      const named =
        term.type === 'command'
          ? term.name
          : term.type === 'option'
            ? term.names.join(', ')
            : term.type === 'argument'
              ? term.metavar
              : undefined;
      if (named === undefined) return [];
      const missing = entry.description === undefined ? [['puni', ...path, named].join(' ')] : [];
      return term.type === 'command'
        ? [...missing, ...undescribedEntries([...path, term.name])]
        : missing;
    });
}

/** Every leaf command's path and the examples its help page carries. */
function leafExamples(path: readonly string[] = []): { path: string; lines: string[] }[] {
  const page = getDocPageSync(puniProgram.parser, [...path]);
  const commands = (page?.sections ?? [])
    .flatMap((section) => section.entries)
    .flatMap((entry) => (entry.term.type === 'command' ? [entry.term.name] : []));
  if (commands.length > 0) return commands.flatMap((name) => leafExamples([...path, name]));
  return [{ path: path.join(' '), lines: readExamples(page?.footer).map(({ line }) => line) }];
}

/** A shell line's words: split at spaces, with double-quoted words kept whole. */
function wordsOf(line: string): string[] {
  return [...line.matchAll(/"([^"]*)"|(\S+)/gu)].map((match) => match[1] ?? match[2] ?? '');
}

/** The text of every test file git tracks under apps and libs. */
function readTests(): string {
  const listed = Bun.spawnSync(['git', 'ls-files', '-z', '--', 'apps', 'libs'], { cwd: root });
  return listed.stdout
    .toString()
    .split('\0')
    .filter((path) => path.endsWith('.test.ts'))
    .map((path) => readFileSync(join(root, path), 'utf8'))
    .join('\n');
}

describe('[p20] every command', () => {
  test('has a test that parses a command line into its request', () => {
    const tests = readTests();
    expect(
      Object.keys(puniCommandBindings).filter((path) => !tests.includes(`kind: '${path}'`)),
    ).toEqual([]);
  });

  test('has a description on each of its commands, options and arguments', () => {
    expect(undescribedEntries()).toEqual([]);
  });

  test('has examples that each parse into that command', () => {
    const misparsed = leafExamples().flatMap(({ path, lines }) =>
      lines.flatMap((line) => {
        const [program, ...args] = wordsOf(line);
        if (program !== 'puni') return [`${path}: ${line} does not start with puni`];
        try {
          const invocation = readInvocation(puniProgram, args, () => undefined);
          const kind =
            invocation.kind === 'command' && 'request' in invocation.command
              ? invocation.command.request.kind
              : undefined;
          return kind === path ? [] : [`${path}: ${line} selects ${String(kind)}`];
        } catch (caught) {
          return [`${path}: ${line} is refused: ${String(caught)}`];
        }
      }),
    );
    expect(misparsed).toEqual([]);
  });

  test('that runs has a description and at least one example on its help page', () => {
    const bare = Object.keys(puniCommandBindings).filter((path) => {
      const page = getDocPageSync(puniProgram.parser, path.split(' '));
      return page?.description === undefined || readExamples(page.footer).length === 0;
    });
    expect(bare).toEqual([]);
  });
});
