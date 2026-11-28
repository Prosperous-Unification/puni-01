import { DiBag } from 'di-bag';
import { createCheckServices } from './check-services.feature';
import { createLatestRules, createRepositoryCheck } from './repository-check.feature';
import { checkRules } from './rule-set.rule';

/**
 * The services of `puni burokrat check`, and the latest rules it judges by for
 * `puni burokrat repo upgrade`; the host supplies the checkout and records resources, the command
 * catalog and the program source.
 */
export const burokratCheckModule = DiBag.createBuilder()
  .withServices({ checkRules: () => checkRules })
  .withServices({ repositoryCheck: createRepositoryCheck, latestRules: createLatestRules })
  .withServices({ burokratCheckServices: createCheckServices })
  .buildModule({
    exportedServiceKeys: ['burokratCheckServices', 'latestRules'],
    moduleLabel: 'puni-burokrat-check',
  });
