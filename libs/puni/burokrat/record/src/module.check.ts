import { DiBag } from 'di-bag';
import type { Clock } from '@puni-monorepo/shared-ports';
import type { CandidateGitRequirements } from './candidate-git.resource';
import type { RecordRequirements } from './contract';
import { burokratRecordModule } from './module';

declare const requirements: RecordRequirements &
  CandidateGitRequirements & { readonly clock: Clock };

DiBag.createBuilder()
  .withInstalledModules([burokratRecordModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    recordsCatalog: () => requirements.recordsCatalog,
    recordsCheck: () => requirements.recordsCheck,
    git: () => requirements.git,
    clock: () => requirements.clock,
  })
  .verifyGraphAtCompileTime() satisfies void;
