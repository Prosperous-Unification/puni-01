import { DiBag } from 'di-bag';
import { createRepositoryPairSetup } from './repository-pair.feature';
import { createRepoServices } from './repo-services.feature';
import { createRulesPinUpgrade } from './rules-pin.feature';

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
