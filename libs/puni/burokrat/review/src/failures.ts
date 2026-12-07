import { defineException } from 'application-exception';

export const PuniReviewRefused = defineException({
  tag: 'puni/burokrat-review/ReviewRefused',
  message: ({
    reason,
  }: {
    readonly reason: string;
    readonly repair?: 'record-values' | undefined;
  }) => reason,
});

export const PuniReviewInputFailed = defineException({
  tag: 'puni/burokrat-review/ReviewInputFailed',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export function refuseReview(reason: string, repair?: 'record-values'): never {
  throw new PuniReviewRefused({ details: { reason, repair } });
}
