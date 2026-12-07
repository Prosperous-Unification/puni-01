import { DiBag } from 'di-bag';
import type { PuniAcceptedOutcomesRequirements } from './accepted-outcomes.resource';
import type { PuniAssessRequirements } from './contract';
import type { PuniHarnessLogsRequirements } from './harness-logs.resource';
import { burokratAssessModule } from './module';
import type { PuniRateCardRequirements } from './rate-card.resource';

declare const requirements: PuniAssessRequirements &
  PuniAcceptedOutcomesRequirements &
  PuniHarnessLogsRequirements &
  PuniRateCardRequirements;

DiBag.createBuilder()
  .withInstalledModules([burokratAssessModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    reviewTemplates: () => requirements.reviewTemplates,
    fileSystem: () => requirements.fileSystem,
    git: () => requirements.git,
  })
  .verifyGraphAtCompileTime() satisfies void;
