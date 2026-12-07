import type { PuniGit, PuniGitMerge } from '@puni-monorepo/shared-ports';
import type { PuniAcceptedOutcome, PuniAcceptedOutcomesResource } from './contract';
import { PuniAcceptedOutcomesUnreadable } from './failures';
import { readMergeSubject } from './merge-subject';
import { isInPeriod } from './period';

export interface PuniAcceptedOutcomesRequirements {
  readonly git: PuniGit;
}

const acceptingBranch = 'main';

/** Any first-parent merge into `main` is an outcome, naming a pull request or not. */
export function createAcceptedOutcomes({
  git,
}: PuniAcceptedOutcomesRequirements): PuniAcceptedOutcomesResource {
  const listMerges = (
    root: string,
    revisions: string,
    ancestry: 'all' | 'first-parent',
  ): readonly PuniGitMerge[] => {
    const listed = git.listMerges(root, revisions, ancestry);
    if ('failure' in listed) {
      throw new PuniAcceptedOutcomesUnreadable({ details: { root, reason: listed.failure } });
    }
    return listed.merges;
  };
  return {
    list(root, period) {
      return listMerges(root, acceptingBranch, 'first-parent')
        .filter(({ committedAt }) => isInPeriod(committedAt.getTime(), period))
        .map(({ hash, committedAt, subject }): PuniAcceptedOutcome => {
          const named = readMergeSubject(subject);
          const nested = listMerges(root, `${hash}^1..${hash}`, 'all')
            .filter((merge) => merge.hash !== hash)
            .flatMap((merge) => readMergeSubject(merge.subject) ?? []);
          return {
            mergeHash: hash,
            mergedAt: committedAt.toISOString(),
            subject,
            pullRequest: named?.pullRequest ?? null,
            headBranch: named?.branch ?? null,
            nestedPullRequests: [...new Set(nested.map(({ pullRequest }) => pullRequest))].sort(
              (left, right) => left - right,
            ),
            memberBranches: [...new Set(nested.map(({ branch }) => branch))].sort(),
          };
        })
        .sort((left, right) => left.mergedAt.localeCompare(right.mergedAt));
    },
  };
}
