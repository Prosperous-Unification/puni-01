import { DiBag } from 'di-bag';
import type { CandidateGitRequirements } from './candidate-git.resource';
import type { RecordRequirements } from './contract';
import { burokratRecordModule } from './module';

declare const requirements: RecordRequirements & CandidateGitRequirements;

DiBag.createBuilder()
  .withInstalledModules([burokratRecordModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    recordsCatalog: () => requirements.recordsCatalog,
    recordsCheck: () => requirements.recordsCheck,
    git: () => requirements.git,
  })
  .verifyGraphAtCompileTime() satisfies void;
