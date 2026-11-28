import { DiBag } from 'di-bag';
import type { CheckCallRequirements, CheckRequirements } from './contract';
import { burokratCheckModule } from './module';

declare const requirements: CheckRequirements & CheckCallRequirements;

DiBag.createBuilder()
  .withInstalledModules([burokratCheckModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    checkoutProjectScope: () => requirements.checkoutProjectScope,
    projectSources: () => requirements.projectSources,
    sourceReaders: () => requirements.sourceReaders,
    recordsCatalog: () => requirements.recordsCatalog,
    commandCatalog: () => requirements.commandCatalog,
    programSource: () => requirements.programSource,
    serviceEnv: DiBag.providerWithLifetime({
      provider: () => requirements.serviceEnv,
      lifetime: 'scoped:one-per-container',
    }),
  })
  .verifyGraphAtCompileTime() satisfies void;
