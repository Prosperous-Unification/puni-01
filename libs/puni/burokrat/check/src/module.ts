import { DiBag } from 'di-bag';
import { createCheckServices } from './check-services.feature';
import {
  createLatestRules,
  createRecordsCheck,
  createRepositoryCheck,
} from './repository-check.feature';
import { checkRules } from './rule-set.rule';

/**
 * The services of `puni burokrat check`, the latest rules it judges by for
 * `puni burokrat repo upgrade`, and its check of a records worktree for `puni burokrat record`; the host supplies the checkout and records resources, the command
 * catalog and the program source.
 */
export const burokratCheckModule = DiBag.createBuilder()
  .withServices({ checkRules: () => checkRules })
  .withServices({
    repositoryCheck: createRepositoryCheck,
    latestRules: createLatestRules,
    recordsCheck: createRecordsCheck,
  })
  .withServices({ burokratCheckServices: createCheckServices })
  .buildModule({
    exportedServiceKeys: ['burokratCheckServices', 'latestRules', 'recordsCheck'],
    moduleLabel: 'puni-burokrat-check',
  });
