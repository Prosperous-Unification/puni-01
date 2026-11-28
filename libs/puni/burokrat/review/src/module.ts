import { DiBag } from 'di-bag';
import { createReviewFileCommand } from './file.command';
import { createReviewNextCommand } from './next.command';
import { createReviewJournal } from './review-journal.resource';
import { createReviewSource } from './review-source.resource';
import {
  createReviewFileService,
  createReviewNextService,
  createReviewStartService,
  createReviewSubmitService,
  createReviewWorkflow,
} from './review.feature';
import { createReviewStartCommand } from './start.command';
import { createReviewSubmitCommand } from './submit.command';

/** The review task workflow, its services and command handlers; the host gives the call's env. */
export const burokratReviewModule = DiBag.createBuilder()
  .withServices({ reviewJournal: createReviewJournal, reviewSource: createReviewSource })
  .withServices({ reviewWorkflow: createReviewWorkflow })
  .withServices({
    burokratReviewStartService: createReviewStartService,
    burokratReviewNextService: createReviewNextService,
    burokratReviewSubmitService: createReviewSubmitService,
    burokratReviewFileService: createReviewFileService,
  })
  .withServices({
    burokratReviewStartCommand: createReviewStartCommand,
    burokratReviewNextCommand: createReviewNextCommand,
    burokratReviewSubmitCommand: createReviewSubmitCommand,
    burokratReviewFileCommand: createReviewFileCommand,
  })
  .buildModule({
    exportedServiceKeys: [
      'burokratReviewStartCommand',
      'burokratReviewNextCommand',
      'burokratReviewSubmitCommand',
      'burokratReviewFileCommand',
      'burokratReviewStartService',
      'burokratReviewNextService',
      'burokratReviewSubmitService',
      'burokratReviewFileService',
    ],
    moduleLabel: 'puni-burokrat-review',
  });
