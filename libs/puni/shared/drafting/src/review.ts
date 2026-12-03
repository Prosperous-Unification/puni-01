import type { ReplyTurn, StoredAcceptance, StoredReview } from '@puni-monorepo/shared-records';
import { type } from 'arktype';
import { digestOfDraft } from './draft-digest';
import type { DraftProblem } from './draft-problem';

/**
 * What the owner's review of a draft replies: the digest of the draft they saw, and what they make of
 * it. It is a closed object without a union, so any agent can be held to it.
 */
export const reviewReply = type({
  '+': 'reject',
  digest: 'string > 0',
  verdict: "'accept' | 'revise' | 'reject' | 'abandon'",
  'notes?': 'string > 0',
});

/** The parsed reply of a review. */
export type ReviewReply = typeof reviewReply.infer;

/** What can be wrong with a review: it is of another draft, or it needs notes and has none. */
export type ReviewProblem = 'another-digest' | 'notes-missing';

/** What a review makes of its document: more drafting, or the end. */
export type ReviewEnding =
  | { readonly outcome: 'revise' }
  | { readonly outcome: 'accepted'; readonly acceptance: StoredAcceptance }
  | { readonly outcome: 'rejected' }
  | { readonly outcome: 'abandoned'; readonly reason: string };

/**
 * Takes the review `reply` of `draft`. To revise needs notes, since the next draft is made from
 * them, unless the reply `saysChanges` in another way; to abandon needs them too, since they are the
 * reason the record gives.
 */
export function takeReview(
  reply: ReviewReply,
  draft: object,
  { stamp, at }: ReplyTurn,
  saysChanges = false,
):
  | { readonly review: StoredReview; readonly ending: ReviewEnding }
  | { readonly problems: readonly DraftProblem<ReviewProblem>[] } {
  const { digest, verdict } = reply;
  const current = digestOfDraft(draft);
  const notes = reply.notes?.trim() ?? '';
  const problems: DraftProblem<ReviewProblem>[] = [];
  if (digest !== current) {
    problems.push({
      code: 'another-digest',
      reason: `the review is of the draft ${digest}; the draft to review is ${current}`,
    });
  }
  if (notes === '' && ((verdict === 'revise' && !saysChanges) || verdict === 'abandon')) {
    problems.push({ code: 'notes-missing', reason: `to ${verdict}, the review must give notes` });
  }
  if (problems.length > 0) return { problems };
  const by = stamp.actor;
  const review = { digest, verdict, ...(notes === '' ? {} : { notes }), by, at };
  switch (verdict) {
    case 'accept':
      return {
        review,
        ending: { outcome: 'accepted', acceptance: { kind: 'owner', digest, by } },
      };
    case 'revise':
      return { review, ending: { outcome: 'revise' } };
    case 'reject':
      return { review, ending: { outcome: 'rejected' } };
    case 'abandon':
      return { review, ending: { outcome: 'abandoned', reason: notes } };
  }
}
