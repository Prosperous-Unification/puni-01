import { DiBag } from 'di-bag';
import type { PuniUiRequirements } from './contract';
import type { PuniKitWorkspaceRequirements } from './kit-workspace.resource';
import { dashUiModule } from './module';

declare const requirements: PuniUiRequirements & PuniKitWorkspaceRequirements;

DiBag.createBuilder()
  .withInstalledModules([dashUiModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    checkoutProjectScope: () => requirements.checkoutProjectScope,
    fileSystem: () => requirements.fileSystem,
    processRunner: () => requirements.processRunner,
  })
  .verifyGraphAtCompileTime() satisfies void;
