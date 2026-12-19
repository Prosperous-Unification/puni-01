import { DiBag } from 'di-bag';
import type { PuniAcceptedOutcomesRequirements } from './accepted-outcomes.resource';
import type { PuniAssessRequirements } from './contract';
import type { PuniDeliveriesRequirements } from './deliveries.resource';
import type { PuniHarnessLogsRequirements } from './harness-logs.resource';
import type { PuniLeafJournalsRequirements } from './leaf-journals.resource';
import { burokratAssessModule } from './module';
import type { PuniRateCardRequirements } from './rate-card.resource';
import type { PuniStoredRunsRequirements } from './stored-runs.resource';

declare const requirements: PuniAssessRequirements &
  PuniAcceptedOutcomesRequirements &
  PuniDeliveriesRequirements &
  PuniHarnessLogsRequirements &
  PuniLeafJournalsRequirements &
  PuniRateCardRequirements &
  PuniStoredRunsRequirements;

DiBag.createBuilder()
  .withInstalledModules([burokratAssessModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    reviewTemplates: () => requirements.reviewTemplates,
    fileSystem: () => requirements.fileSystem,
    git: () => requirements.git,
    checkoutFiles: () => requirements.checkoutFiles,
    recordsCatalog: () => requirements.recordsCatalog,
    runStores: () => requirements.runStores,
  })
  .verifyGraphAtCompileTime() satisfies void;
