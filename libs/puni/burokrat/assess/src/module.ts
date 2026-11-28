import { DiBag } from 'di-bag';
import { createAcceptedOutcomes } from './accepted-outcomes.resource';
import { createHarnessLogs } from './harness-logs.resource';
import { createOutcomeAssessment, createOutcomesService } from './outcome-assessment.feature';
import { createOutcomesCommand } from './outcomes.command';
import { createRateCards } from './rate-card.resource';
import { createTemplatesCommand } from './templates.command';
import { createTemplatesService } from './templates.feature';

/** `puni burokrat assess`; the host supplies `checkoutRegistry`, `fileSystem`, `git` and the env. */
export const burokratAssessModule = DiBag.createBuilder()
  .withServices({
    rateCards: createRateCards,
    acceptedOutcomes: createAcceptedOutcomes,
    harnessLogs: createHarnessLogs,
  })
  .withServices({ outcomeAssessment: createOutcomeAssessment })
  .withServices({
    burokratAssessOutcomesService: createOutcomesService,
    burokratAssessTemplatesService: createTemplatesService,
  })
  .withServices({
    burokratAssessOutcomesCommand: createOutcomesCommand,
    burokratAssessTemplatesCommand: createTemplatesCommand,
  })
  .buildModule({
    exportedServiceKeys: [
      'burokratAssessOutcomesCommand',
      'burokratAssessOutcomesService',
      'burokratAssessTemplatesCommand',
      'burokratAssessTemplatesService',
    ],
    moduleLabel: 'puni-burokrat-assess',
  });
