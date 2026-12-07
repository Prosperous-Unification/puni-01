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
import {
  PuniCommitRangeRefused,
  PuniMergedNeedsCommits,
  PuniProjectScopeRefused,
  PuniScopeOptionsConflict,
} from './failures';

/**
 * The services of the check group: `burokrat check` judges the repository the call's workspace
 * root stands in and answers the verdict. A `project` that names no project, a scoping option for
 * a repository other than `system-state`, two scoping options, a `--commits` that is no range or
 * names no commit, `--merged` without it, or a pin later than every rule this puni knows is
 * thrown as `PuniServiceCallRefused`: nothing was judged. A file the check needs that cannot be read, a
 * source reader that cannot read at all, or one failing on a file, as `PuniServiceCallDefective`.
 */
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
  };
}
