import type { PuniRepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import { PuniReviewTemplateFailed, type PuniReviewTemplates } from '@puni-monorepo/shared-records';
import {
  defectCall,
  type PuniServiceTable,
  serviceOf,
  unlessStopped,
} from '@puni-monorepo/shared-service';
import type { PuniAssessCommandSignatures, PuniOutcomeCostAssessor } from './contract';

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
    'burokrat assess outcomes': {
      name: 'burokrat assess outcomes',
      run: async ({ input, env }) => ({
        output: unlessStopped(await outcomeAssessment.assess(env.workspace.root, input)).breakdown,
      }),
    },
  };
}
