import { type PuniServiceTable, serviceOf, unlessStopped } from '@puni-monorepo/shared-service';
import type {
  PuniRepoCommandSignatures,
  PuniRepositoryPairCreator,
  PuniRulesPinUpgrader,
} from './contract';

/**
 * The services of the repo group: `burokrat repo init` creates the pair from the call's workspace
 * root and answers it; `burokrat repo upgrade` raises that workspace's pin and answers what it
 * found. A refused name, owner, directory or pin is thrown as `PuniServiceCallRefused`, a defective
 * repository or shipped `AGENTS.md` as `PuniServiceCallDefective`.
 */
export function createRepoServices({
  repositoryPairSetup,
  rulesPinUpgrade,
}: {
  readonly repositoryPairSetup: PuniRepositoryPairCreator;
  readonly rulesPinUpgrade: PuniRulesPinUpgrader;
}): PuniServiceTable<PuniRepoCommandSignatures> {
  return {
    'burokrat repo init': serviceOf('burokrat repo init', (root, input) => {
      const { state, records } = unlessStopped(repositoryPairSetup.init(root, input));
      return { state, records };
    }),
    'burokrat repo upgrade': serviceOf('burokrat repo upgrade', (root) =>
      unlessStopped(rulesPinUpgrade.upgrade(root)),
    ),
  };
}
