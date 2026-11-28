import { DiBag } from 'di-bag';
import { createAcceptedOutcomes } from './accepted-outcomes.resource';
import { createAssessServices } from './assess-services.feature';
import { createHarnessLogs } from './harness-logs.resource';
import { createOutcomeAssessment } from './outcome-assessment.feature';
import { createRateCards } from './rate-card.resource';

/**
 * The services of `puni burokrat assess`; the host supplies `checkoutRegistry`,
 * `reviewTemplates`, `fileSystem` and `git`.
 */
export const burokratAssessModule = DiBag.createBuilder()
  .withServices({
    rateCards: createRateCards,
    acceptedOutcomes: createAcceptedOutcomes,
    harnessLogs: createHarnessLogs,
  })
  .withServices({ outcomeAssessment: createOutcomeAssessment })
  .withServices({ burokratAssessServices: createAssessServices })
  .buildModule({
    exportedServiceKeys: ['burokratAssessServices'],
    moduleLabel: 'puni-burokrat-assess',
  });
