import { DiBag } from 'di-bag';
import { createAcceptedOutcomes } from './accepted-outcomes.resource';
import { createAssessServices } from './assess-services.feature';
import { createDeliveries } from './deliveries.resource';
import { createHarnessLogs } from './harness-logs.resource';
import { createLeafJournals } from './leaf-journals.resource';
import { createOutcomeAssessment } from './outcome-assessment.feature';
import { createRateCards } from './rate-card.resource';
import { createStoredRuns } from './stored-runs.resource';

export const burokratAssessModule = DiBag.createBuilder()
  .withServices({
    rateCards: createRateCards,
    acceptedOutcomes: createAcceptedOutcomes,
    deliveries: createDeliveries,
    harnessLogs: createHarnessLogs,
    storedRuns: createStoredRuns,
    leafJournals: createLeafJournals,
  })
  .withServices({ outcomeAssessment: createOutcomeAssessment })
  .withServices({ burokratAssessServices: createAssessServices })
  .buildModule({
    exportedServiceKeys: ['burokratAssessServices'],
    moduleLabel: 'puni-burokrat-assess',
  });
