import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import { PuniReviewTemplateFailed, type PuniReviewTemplates } from '@puni-monorepo/shared-records';
import {
  defectCall,
  refuseCall,
  type PuniServiceTable,
  serviceOf,
} from '@puni-monorepo/shared-service';
import type { PuniAssessCommandSignatures, PuniOutcomeCostAssessor } from './contract';

/**
 * The services of the assess group. `burokrat assess templates` answers the template versions of
 * the system-state repository found from the call's workspace root; an unreadable catalog is
 * thrown as `PuniServiceCallDefective`, an unreadable repository as the checkout's defect.
 * `burokrat assess outcomes` answers the period's cost per accepted outcome for that workspace; a
 * period that is none is thrown as `PuniServiceCallRefused`, an input that cannot be read or is malformed
 * as `PuniServiceCallDefective`.
 */
export function createAssessServices({
  checkoutRegistry,
  reviewTemplates,
  outcomeAssessment,
}: {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly reviewTemplates: PuniReviewTemplates;
  readonly outcomeAssessment: PuniOutcomeCostAssessor;
}): PuniServiceTable<PuniAssessCommandSignatures> {
  return {
    'burokrat assess templates': serviceOf('burokrat assess templates', (root) => {
      try {
        return reviewTemplates.list(
          checkoutRegistry.resolve(checkoutRegistry.locate(root), 'system-state').root,
        );
      } catch (cause) {
        if (cause instanceof PuniReviewTemplateFailed) return defectCall(cause.message, cause);
        throw cause;
      }
    }),
    'burokrat assess outcomes': serviceOf('burokrat assess outcomes', (root, input) => {
      const outcome = outcomeAssessment.assess(root, {
        kind: 'burokrat assess outcomes',
        json: false,
        ...input,
      });
      switch (outcome.kind) {
        case 'assessed':
          return outcome.breakdown;
        case 'refused':
          return refuseCall(outcome.reason);
        case 'failed':
          return defectCall(outcome.reason);
      }
    }),
  };
}
