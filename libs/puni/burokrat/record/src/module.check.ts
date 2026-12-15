import { DiBag } from 'di-bag';
import type { PuniCandidateGitRequirements } from './candidate-git.resource';
import type { PuniRecordRequirements } from './contract';
import { burokratRecordModule } from './module';
import type { createRemoteRecords } from './remote-records.resource';

declare const requirements: PuniRecordRequirements &
  PuniCandidateGitRequirements &
  Parameters<typeof createRemoteRecords>[0];

DiBag.createBuilder()
  .withInstalledModules([burokratRecordModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    recordsCatalog: () => requirements.recordsCatalog,
    recordsCheck: () => requirements.recordsCheck,
    git: () => requirements.git,
    fileSystem: () => requirements.fileSystem,
    clock: () => requirements.clock,
    ids: () => requirements.ids,
  })
  .verifyGraphAtCompileTime() satisfies void;
