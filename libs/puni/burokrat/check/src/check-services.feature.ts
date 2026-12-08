import {
  PuniFileUnreadable,
  PuniProjectUnknown,
  PuniRevisionUnknown,
  PuniRulesPinAhead,
  PuniSourceReaderUnusable,
  PuniSourceReaderFailedOnFile,
} from '@puni-monorepo/shared-checkout';
import {
  defectCall,
  refuseCall,
  type PuniServiceTable,
  serviceOf,
} from '@puni-monorepo/shared-service';
import type { PuniCheckCommandSignatures, PuniRepositoryChecker } from './contract';
import { listBackedPrinciples } from './principles';
import { smokeTests, testPriorities, testPriorityMarking } from './test-priorities';
import {
  PuniCommitRangeRefused,
  PuniMergedNeedsCommits,
  PuniProjectScopeRefused,
  PuniScopeOptionsConflict,
} from './failures';

export function createCheckServices({
  repositoryCheck,
}: {
  readonly repositoryCheck: PuniRepositoryChecker;
}): PuniServiceTable<PuniCheckCommandSignatures> {
  return {
    'burokrat check': serviceOf('burokrat check', (root, input) => {
      try {
        return repositoryCheck.check(input, root);
      } catch (caught) {
        if (
          caught instanceof PuniFileUnreadable ||
          caught instanceof PuniSourceReaderUnusable ||
          caught instanceof PuniSourceReaderFailedOnFile
        ) {
          return defectCall(caught.message, caught);
        }
        if (
          caught instanceof PuniRulesPinAhead ||
          caught instanceof PuniProjectUnknown ||
          caught instanceof PuniProjectScopeRefused ||
          caught instanceof PuniScopeOptionsConflict ||
          caught instanceof PuniCommitRangeRefused ||
          caught instanceof PuniMergedNeedsCommits ||
          caught instanceof PuniRevisionUnknown
        ) {
          return refuseCall(caught.message, caught);
        }
        throw caught;
      }
    }),
    'burokrat principles': serviceOf('burokrat principles', () => listBackedPrinciples()),
    'burokrat priorities': serviceOf('burokrat priorities', () => ({
      marking: testPriorityMarking,
      levels: testPriorities,
      smoke: smokeTests,
    })),
  };
}
