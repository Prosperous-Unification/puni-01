import { isRecord, type PuniRecordKind } from '@puni-monorepo/shared-checkout';
import { judgeIdeaBody } from './idea-body';
import { judgeReviewBody } from './review-markdown';
import { readRecordData, recordDataSchemas } from './record-data';
import { readRecordBody } from './record-text';

/** What is wrong with the body of a record of `kind` about to be filed, as a phrase after "body". */
export function judgeRecordBody(kind: PuniRecordKind, body: string): string | undefined {
  if (kind !== 'idea') return judgeReviewBody(kind, body);
  const problems = judgeIdeaBody(body);
  return problems.length === 0
    ? undefined
    : `${problems.join('; ')}; write each section and pass the body with --body-file`;
}

export function isStructuredPlanDraft(text: string): boolean {
  const body = readRecordBody(text);
  if (body === undefined) return false;
  const held = readRecordData('plan', body, recordDataSchemas);
  return (
    held.kind === 'document' && isRecord(held.document) && held.document['outcome'] === 'draft'
  );
}
