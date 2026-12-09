import type { PuniRecordKind } from '@puni-monorepo/shared-checkout';
import { judgeIdeaBody } from './idea-body';
import { judgeReviewBody } from './review-markdown';

/** What is wrong with the body of a record of `kind` about to be filed, as a phrase after "body". */
export function judgeRecordBody(kind: PuniRecordKind, body: string): string | undefined {
  if (kind !== 'idea') return judgeReviewBody(kind, body);
  const problems = judgeIdeaBody(body);
  return problems.length === 0
    ? undefined
    : `${problems.join('; ')}; write each section and pass the body with --body-file`;
}
