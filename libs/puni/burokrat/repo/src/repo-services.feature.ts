import {
  defectCall,
  refuseCall,
  type PuniServiceTable,
  serviceOf,
} from '@puni-monorepo/shared-service';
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
      const outcome = repositoryPairSetup.init(root, { kind: 'burokrat repo init', ...input });
      switch (outcome.kind) {
        case 'created':
          return { state: outcome.state, records: outcome.records };
        case 'refused':
          return refuseCall(outcome.reason);
        case 'defective':
          return defectCall(outcome.reason);
      }
    }),
    'burokrat repo upgrade': serviceOf('burokrat repo upgrade', (root) => {
      const outcome = rulesPinUpgrade.upgrade(root);
      switch (outcome.kind) {
        case 'refused':
          return refuseCall(outcome.reason);
        case 'defective':
          return defectCall(outcome.reason);
        default:
          return outcome;
      }
    }),
  };
}
