import { DiBag } from 'di-bag';
import type { CandidateGitRequirements } from './candidate-git.resource';
import type { RecordRequirements } from './contract';
import { burokratRecordModule } from './module';
import type { createRemoteRecords } from './remote-records.resource';

declare const requirements: RecordRequirements &
  CandidateGitRequirements &
  Parameters<typeof createRemoteRecords>[0];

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
