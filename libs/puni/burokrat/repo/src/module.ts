import { DiBag } from 'di-bag';
import { createRepoInitCommand } from './repo-init.command';
import { createRepoUpgradeCommand } from './repo-upgrade.command';
import { createRepoInitService, createRepositoryPairSetup } from './repository-pair.feature';
import { createRepoUpgradeService, createRulesPinUpgrade } from './rules-pin.feature';

/**
 * `puni burokrat repo init` and `repo upgrade`; the host supplies the checkout resources, the
 * program source and the latest rules, the call's env.
 */
export const burokratRepoModule = DiBag.createBuilder()
  .withServices({
    repositoryPairSetup: createRepositoryPairSetup,
    rulesPinUpgrade: createRulesPinUpgrade,
  })
  .withServices({
    burokratRepoInitService: createRepoInitService,
    burokratRepoUpgradeService: createRepoUpgradeService,
  })
  .withServices({
    burokratRepoInitCommand: createRepoInitCommand,
    burokratRepoUpgradeCommand: createRepoUpgradeCommand,
  })
  .buildModule({
    exportedServiceKeys: [
      'burokratRepoInitCommand',
      'burokratRepoInitService',
      'burokratRepoUpgradeCommand',
      'burokratRepoUpgradeService',
    ],
    moduleLabel: 'puni-burokrat-repo',
  });
