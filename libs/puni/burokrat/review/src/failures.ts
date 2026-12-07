import { defineException } from 'application-exception';

/** An invalid review request, task response, or attempt to file an unfinished review. */
export const PuniReviewRefused = defineException({
  tag: 'puni/burokrat-review/ReviewRefused',
  message: ({
    reason,
  }: {
    readonly reason: string;
    readonly repair?: 'record-values' | undefined;
  }) => reason,
});

/** A journal or source snapshot that could not be read or updated. */
export const PuniReviewInputFailed = defineException({
  tag: 'puni/burokrat-review/ReviewInputFailed',
  message: ({ reason }: { readonly reason: string }) => reason,
});

/** Reports a refusal with a field or task-specific reason, and what can repair it, where a caller can. */
export function refuseReview(reason: string, repair?: 'record-values'): never {
  throw new PuniReviewRefused({ details: { reason, repair } });
}
