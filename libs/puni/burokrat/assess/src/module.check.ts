import { DiBag } from 'di-bag';
import type { AcceptedOutcomesRequirements } from './accepted-outcomes.resource';
import type { AssessCallRequirements, AssessRequirements } from './contract';
import type { HarnessLogsRequirements } from './harness-logs.resource';
import { burokratAssessModule } from './module';
import type { RateCardRequirements } from './rate-card.resource';

declare const requirements: AssessRequirements &
  AssessCallRequirements &
  AcceptedOutcomesRequirements &
  HarnessLogsRequirements &
  RateCardRequirements;

DiBag.createBuilder()
  .withInstalledModules([burokratAssessModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    reviewTemplates: () => requirements.reviewTemplates,
    fileSystem: () => requirements.fileSystem,
    git: () => requirements.git,
    serviceEnv: DiBag.providerWithLifetime({
      provider: () => requirements.serviceEnv,
      lifetime: 'scoped:one-per-container',
    }),
  })
  .verifyGraphAtCompileTime() satisfies void;
