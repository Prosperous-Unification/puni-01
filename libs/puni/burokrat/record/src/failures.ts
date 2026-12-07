import { defineException } from 'application-exception';

/** Git failed while a candidate was filed, checked or published. */
export const PuniCandidateGitFailed = defineException({
  tag: 'puni/burokrat-record/CandidateGitFailed',
  message: ({ doing, reason }: { readonly doing: string; readonly reason: string }) =>
    `cannot ${doing}: ${reason}`,
});
