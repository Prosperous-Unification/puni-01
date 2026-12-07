import { DiBag } from 'di-bag';
import type { PuniRecordsRequirements } from './contract';
import { recordsModule } from './module';

declare const requirements: PuniRecordsRequirements;

DiBag.createBuilder()
  .withInstalledModules([recordsModule])
  .withServices({
    clock: () => requirements.clock,
    fileSystem: () => requirements.fileSystem,
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
  })
  .verifyGraphAtCompileTime() satisfies void;
