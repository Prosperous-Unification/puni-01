import { DiBag } from 'di-bag';
import { createCheckServices } from './check-services.feature';
import {
  createLatestRules,
  createRecordsCheck,
  createRepositoryCheck,
} from './repository-check.feature';
import { checkRules } from './rule-set.rule';

export { latestRulesVersion, ruleIds } from './rule-set.rule';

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
