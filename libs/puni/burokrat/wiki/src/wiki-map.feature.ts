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
  refuseCall,
  type PuniServiceTable,
  serviceOf,
  unlessStopped,
} from '@puni-monorepo/shared-service';
import type {
  PuniWikiCommandSignatures,
  PuniWikiMapOutcome,
  PuniWikiMapPrinter,
  PuniWikiRequirements,
} from './contract';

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
        kind: 'defective',
        reason: `wiki map needs the system-state repository; ${file} declares this-repo-type ${repository.type}`,
      };
    }
    const files = checkoutFiles.open(repository.root, repository.type);
    const sources = readMapSources(files, projectSources, repository.registry.rulesVersion);
    if (sources.defects.length > 0) {
      const named = sources.defects.map(
        (defect) => `${defect.path}: ${defect.message}; fix: ${defect.remedy}`,
      );
      return { kind: 'defective', reason: named.join('; ') };
    }
    const purposes = repository.registry.partitionReadWhen;
    const problems = judgePurposes(sources.projects, purposes);
    if (problems.length > 0) {
      const named = problems.map(({ message, remedy }) => `puni.json: ${message}; fix: ${remedy}`);
      return { kind: 'defective', reason: named.join('; ') };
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
        return { kind: 'defective', reason, cause: caught };
      }
    },
  };
}

function listNames(names: readonly string[]): string {
  return names.length === 0 ? 'none' : names.join(', ');
}

export function createWikiMapServices({
  wikiMapPrinter,
}: {
  readonly wikiMapPrinter: PuniWikiMapPrinter;
}): PuniServiceTable<Pick<PuniWikiCommandSignatures, 'burokrat wiki map'>> {
  return {
    'burokrat wiki map': serviceOf('burokrat wiki map', (root, input) => {
      const outcome = unlessStopped(wikiMapPrinter.print(root, input.partition));
      if (outcome.kind === 'printed') return { text: outcome.text };
      return refuseCall(
        `the map has no section or partition ${JSON.stringify(outcome.argument)}; its sections: ${listNames(outcome.sections)}; its partitions: ${listNames(outcome.partitions)}`,
      );
    }),
  };
}
