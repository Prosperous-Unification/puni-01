import { DiBag } from 'di-bag';
import type { RepoRequirements } from './contract';
import { burokratRepoModule } from './module';

declare const requirements: RepoRequirements;

DiBag.createBuilder()
  .withInstalledModules([burokratRepoModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    programSource: () => requirements.programSource,
    latestRules: () => requirements.latestRules,
    serviceEnv: DiBag.providerWithLifetime({
      provider: () => requirements.serviceEnv,
      lifetime: 'scoped:one-per-container',
    }),
  })
  .verifyGraphAtCompileTime() satisfies void;
