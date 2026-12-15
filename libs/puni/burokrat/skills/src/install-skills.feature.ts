import { resolve } from 'node:path';
import {
  explainDefect,
  type PuniRepositoryPairsResource,
  type PuniStateLookup,
} from '@puni-monorepo/shared-checkout';
import { type PuniServiceTable, serviceOf, unlessStopped } from '@puni-monorepo/shared-service';
import type {
  PuniRouteHooksResource,
  PuniSkillFilesResource,
  PuniSkillsInstaller,
  PuniRouteDirectives,
  PuniSkillsCommandSignatures,
} from './contract';

/**
 * Runs from either checkout of a pair. The skill goes in the state checkout alone, so the two
 * cannot drift; the records get only the hook that leads there, and may be absent.
 */
export function createSkillsInstaller({
  repositoryPairs,
  skillFiles,
  routeHooks,
}: {
  readonly repositoryPairs: PuniRepositoryPairsResource;
  readonly skillFiles: PuniSkillFilesResource;
  readonly routeHooks: PuniRouteHooksResource;
}): PuniSkillsInstaller {
  return (cwd, platform) => {
    try {
      const found = repositoryPairs.locateState(cwd);
      if (found.kind !== 'found') {
        return { kind: 'defective', reason: explainNoState(found, cwd) };
      }
      const { state, enteredRecords } = found;
      const looked =
        enteredRecords === undefined
          ? repositoryPairs.locateRecords(state)
          : ({ kind: 'found', records: enteredRecords } as const);
      const records = looked.kind === 'found' ? looked.records : undefined;
      const planned = routeHooks.plan({ state: state.root, records }, platform);
      if ('kind' in planned) return planned;
      const skills = skillFiles.install(state.root, platform);
      if (skills.kind !== 'installed') return skills;
      const hooks = planned.apply();
      // Paths are relative to the checkout the command ran in, so the state's are whole from the records.
      const shown = (paths: readonly string[]): readonly string[] =>
        enteredRecords === undefined ? paths : paths.map((path) => resolve(state.root, path));
      return {
        kind: 'installed',
        created: shown([...skills.created, ...hooks.created]),
        updated: shown([...skills.updated, ...hooks.updated]),
        legacy: shown(skills.legacy),
        unrouted:
          looked.kind === 'unusable' && (platform === undefined || platform === 'claude')
            ? looked.reason
            : undefined,
      };
    } catch (caught) {
      const reason = explainDefect(caught);
      if (reason === undefined) throw caught;
      return { kind: 'defective', reason, cause: caught };
    }
  };
}

function explainNoState(found: Exclude<PuniStateLookup, { kind: 'found' }>, cwd: string): string {
  const remedy =
    'run skills install from the system-state repository, whose Git root holds puni.json, or from the records checkout beside it';
  if (found.kind === 'outside-git') return `${cwd} is in no Git checkout; ${remedy}`;
  const problems = found.problems.map((problem) => `; ${problem}`).join('');
  return `no system-state checkout registers ${found.root}${problems}; ${remedy}`;
}

export function createSkillsServices({
  skillsInstaller,
  routeDirectives,
}: {
  readonly skillsInstaller: PuniSkillsInstaller;
  readonly routeDirectives: PuniRouteDirectives;
}): PuniServiceTable<PuniSkillsCommandSignatures> {
  return {
    'burokrat skills route': serviceOf('burokrat skills route', (root) => routeDirectives(root)),
    'burokrat skills install': serviceOf('burokrat skills install', (root, input) => {
      return unlessStopped(skillsInstaller(root, input.platform));
    }),
  };
}
