import { DiBag } from 'di-bag';
import type { PuniReviewRequirements } from './contract';
import { burokratReviewModule } from './module';
import { createReviewJournal } from './review-journal.resource';
import { createReviewSource } from './review-source.resource';
import type { createJournaledReview } from './review.feature';

declare const requirements: PuniReviewRequirements &
  Parameters<typeof createReviewJournal>[0] &
  Parameters<typeof createReviewSource>[0] &
  Pick<Parameters<typeof createJournaledReview>[0], 'ids' | 'clock'>;

DiBag.createBuilder()
  .withInstalledModules([burokratReviewModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    remoteRecords: () => requirements.remoteRecords,
    recordsCatalog: () => requirements.recordsCatalog,
    reviewTemplates: () => requirements.reviewTemplates,
    fileSystem: () => requirements.fileSystem,
    git: () => requirements.git,
    workingTreeDigest: () => requirements.workingTreeDigest,
    ids: () => requirements.ids,
    clock: () => requirements.clock,
  })
  .verifyGraphAtCompileTime() satisfies void;
