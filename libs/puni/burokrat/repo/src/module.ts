import { DiBag } from 'di-bag';
import { createRepositoryPairSetup } from './repository-pair.feature';
import { createRepoServices } from './repo-services.feature';
import { createRulesPinUpgrade } from './rules-pin.feature';

/**
 * The services of `puni burokrat repo init` and `repo upgrade`; the host supplies the checkout
 * resources, the program source and the latest rules.
 */
export const burokratRepoModule = DiBag.createBuilder()
  .withServices({
    repositoryPairSetup: createRepositoryPairSetup,
    rulesPinUpgrade: createRulesPinUpgrade,
  })
  .withServices({ burokratRepoServices: createRepoServices })
  .buildModule({
    exportedServiceKeys: ['burokratRepoServices'],
    moduleLabel: 'puni-burokrat-repo',
  });
