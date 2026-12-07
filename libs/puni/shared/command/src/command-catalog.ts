import { formatMessage, getDocPageSync } from '@optique/core';
import { PuniCommandTreeInvalid } from './failures';
import type { PuniCliProgram } from './program';

export interface PuniCommandBrief {
  readonly path: string;
  readonly brief: string;
}

/** Of the composed CLI: a group library cannot see the whole tree. */
export interface PuniCommandCatalog {
  list(): readonly PuniCommandBrief[];
}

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
