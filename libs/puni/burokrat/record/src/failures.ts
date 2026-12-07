import { defineException } from 'application-exception';

export const PuniCandidateGitFailed = defineException({
  tag: 'puni/burokrat-record/CandidateGitFailed',
  message: ({ doing, reason }: { readonly doing: string; readonly reason: string }) =>
    `cannot ${doing}: ${reason}`,
});
