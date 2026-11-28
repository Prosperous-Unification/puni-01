import { DiBag } from 'di-bag';
import type { WikiCallRequirements, WikiRequirements } from './contract';
import { burokratWikiModule } from './module';

declare const requirements: WikiRequirements & WikiCallRequirements;

DiBag.createBuilder()
  .withInstalledModules([burokratWikiModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    projectSources: () => requirements.projectSources,
    serviceEnv: DiBag.providerWithLifetime({
      provider: () => requirements.serviceEnv,
      lifetime: 'scoped:one-per-container',
    }),
  })
  .verifyGraphAtCompileTime() satisfies void;
