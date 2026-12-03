import { DiBag } from 'di-bag';
import type { RecordRequirements } from './contract';
import { burokratRecordModule } from './module';

declare const requirements: RecordRequirements;

DiBag.createBuilder()
  .withInstalledModules([burokratRecordModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    recordsCatalog: () => requirements.recordsCatalog,
  })
  .verifyGraphAtCompileTime() satisfies void;
