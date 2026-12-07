import { DiBag } from 'di-bag';
import { createReviewJournal } from './review-journal.resource';
import { createReviewSource } from './review-source.resource';
import { createReviewServices, createJournaledReview } from './review.feature';

/** The review task workflow and the services of its leaves, by command path. */
export const burokratReviewModule = DiBag.createBuilder()
  .withServices({ reviewJournal: createReviewJournal, reviewSource: createReviewSource })
  .withServices({ journaledReview: createJournaledReview })
  .withServices({ burokratReviewServices: createReviewServices })
  .buildModule({
    exportedServiceKeys: ['burokratReviewServices'],
    moduleLabel: 'puni-burokrat-review',
  });
