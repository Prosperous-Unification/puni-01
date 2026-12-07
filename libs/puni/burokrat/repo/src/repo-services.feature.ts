import { type PuniServiceTable, serviceOf, unlessStopped } from '@puni-monorepo/shared-service';
import type {
  PuniRepoCommandSignatures,
  PuniRepositoryPairCreator,
  PuniRulesPinUpgrader,
} from './contract';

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
