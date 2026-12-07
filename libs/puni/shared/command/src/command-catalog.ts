import { formatMessage, getDocPageSync } from '@optique/core';
import { PuniCommandTreeInvalid } from './failures';
import type { PuniCliProgram } from './program';

/** One command of the CLI tree: its full canonical path, such as `puni burokrat`, and brief. */
export interface PuniCommandBrief {
  readonly path: string;
  readonly brief: string;
}

/** Every command of the composed CLI; a group library cannot see the whole tree. */
export interface PuniCommandCatalog {
  list(): readonly PuniCommandBrief[];
}

/**
 * Every group and command of `program`'s tree, read from the doc pages of its parser: each command
 * entry on the page at a path is a child, visited in turn. Paths use canonical names; help and
 * completion, which the runner adds, are not part of the tree.
 *
 * @throws PuniCommandTreeInvalid when a page cannot be built or a command has no brief.
 */
export function listCommands<Value>(program: PuniCliProgram<Value>): PuniCommandBrief[] {
  const commands: PuniCommandBrief[] = [];
  const visit = (path: readonly string[]): void => {
    const page = getDocPageSync(program.parser, path);
    if (page === undefined) {
      const named = [program.name, ...path].join(' ');
      throw new PuniCommandTreeInvalid({ details: { path: named, problem: 'has no doc page' } });
    }
    for (const entry of page.sections.flatMap((section) => section.entries)) {
      if (entry.term.type !== 'command') continue;
      const childPath = [...path, entry.term.name];
      const fullPath = [program.name, ...childPath].join(' ');
      if (entry.description === undefined) {
        throw new PuniCommandTreeInvalid({ details: { path: fullPath, problem: 'has no brief' } });
      }
      commands.push({ path: fullPath, brief: formatMessage(entry.description, { colors: false }) });
      visit(childPath);
    }
  };
  visit([]);
  return commands;
}
