import { DiBag } from 'di-bag';
import { createReviewJournal } from './review-journal.resource';
import { createReviewSource } from './review-source.resource';
import { createReviewServices, createJournaledReview } from './review.feature';

export const burokratReviewModule = DiBag.createBuilder()
  .withServices({ reviewJournal: createReviewJournal, reviewSource: createReviewSource })
  .withServices({ journaledReview: createJournaledReview })
  .withServices({ burokratReviewServices: createReviewServices })
  .buildModule({
    exportedServiceKeys: ['burokratReviewServices'],
    moduleLabel: 'puni-burokrat-review',
  });
