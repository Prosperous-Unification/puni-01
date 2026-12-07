import { join } from 'node:path';
import {
  explainDefect,
  judgePurposes,
  listPartitions,
  listSections,
  readPuniCommandWords,
  readMapSources,
  renderPartitionMap,
  renderRootMap,
  renderSectionMap,
} from '@puni-monorepo/shared-checkout';
import {
  defectCall,
  refuseCall,
  type PuniServiceTable,
  serviceOf,
} from '@puni-monorepo/shared-service';
import type {
  PuniWikiCommandSignatures,
  PuniWikiMapOutcome,
  PuniWikiMapPrinter,
  PuniWikiRequirements,
} from './contract';

/**
 * The {@link PuniWikiMapPrinter}: against the system-state repository found from `cwd` it reads the
 * map's sources (its wiki pages, and its projects through every one of `projectSources`) and the
 * purposes the `map` of its `puni.json` gives, and renders the root, or the wiki section whose
 * directory `argument` names, or else the partition it names. An argument naming neither is
 * `unknown`. Defects in the sources, each named with its remedy, every problem `judgePurposes`
 * finds in the purposes (the ones `index.purpose` reports), a file that cannot be read, a git that
 * cannot list the checkout, or a `puni.json` declaring a `this-repo-type` other than
 * `system-state`, are `refused`. Anything else propagates.
 */
export function createWikiMapPrinter({
  checkoutRegistry,
  checkoutFiles,
  projectSources,
}: PuniWikiRequirements): PuniWikiMapPrinter {
  const print = (cwd: string, argument: string | undefined): PuniWikiMapOutcome => {
    const repository = checkoutRegistry.locate(cwd);
    if (repository.type !== 'system-state') {
      const file = join(repository.root, 'puni.json');
      return {
        kind: 'refused',
        reason: `wiki map needs the system-state repository; ${file} declares this-repo-type ${repository.type}`,
      };
    }
    const files = checkoutFiles.open(repository.root, repository.type);
    const sources = readMapSources(files, projectSources, repository.registry.rules);
    if (sources.defects.length > 0) {
      const named = sources.defects.map(
        (defect) => `${defect.path}: ${defect.message}; fix: ${defect.remedy}`,
      );
      return { kind: 'refused', reason: named.join('; ') };
    }
    const purposes = repository.registry.map;
    const problems = judgePurposes(sources.projects, purposes);
    if (problems.length > 0) {
      const named = problems.map(({ message, remedy }) => `puni.json: ${message}; fix: ${remedy}`);
      return { kind: 'refused', reason: named.join('; ') };
    }
    const content = { ...sources, purposes, invocation: readPuniCommandWords(files) };
    if (argument === undefined) return { kind: 'printed', text: renderRootMap(content).text };
    const sections = listSections(sources.pages);
    const within = sections.find(({ directory }) => directory === argument);
    if (within !== undefined) {
      return { kind: 'printed', text: renderSectionMap(content, within).text };
    }
    const partitions = listPartitions(sources.projects);
    if (!partitions.includes(argument)) {
      return {
        kind: 'unknown',
        argument,
        partitions,
        sections: sections.map(({ directory }) => directory),
      };
    }
    return { kind: 'printed', text: renderPartitionMap(content, argument).text };
  };
  return {
    print(cwd, argument) {
      try {
        return print(cwd, argument);
      } catch (caught) {
        const reason = explainDefect(caught);
        if (reason === undefined) throw caught;
        return { kind: 'refused', reason };
      }
    },
  };
}

/** The names of an `unknown` map argument's choices, or `none`. */
function listNames(names: readonly string[]): string {
  return names.length === 0 ? 'none' : names.join(', ');
}

/**
 * The services of the wiki group: `burokrat wiki map` prints the map of the call's workspace and
 * answers its text. An argument naming no section or partition the map shows is thrown as
 * `PuniServiceCallRefused` naming every one it does; a map that cannot be printed as `PuniServiceCallDefective`.
 */
export function createWikiServices({
  wikiMapPrinter,
}: {
  readonly wikiMapPrinter: PuniWikiMapPrinter;
}): PuniServiceTable<PuniWikiCommandSignatures> {
  return {
    'burokrat wiki map': serviceOf('burokrat wiki map', (root, input) => {
      const outcome = wikiMapPrinter.print(root, input.partition);
      switch (outcome.kind) {
        case 'printed':
          return { text: outcome.text };
        case 'unknown':
          return refuseCall(
            `the map has no section or partition ${JSON.stringify(outcome.argument)}; its sections: ${listNames(outcome.sections)}; its partitions: ${listNames(outcome.partitions)}`,
          );
        case 'refused':
          return defectCall(outcome.reason);
      }
    }),
  };
}
