import { type } from 'arktype';

/**
 * What the owner's review of a draft replies: the digest of the draft they saw, and what they make of
 * it. It is a closed object without a union, so any agent can be held to it.
 */
export const reviewReplySchema = type({
  '+': 'reject',
  digest: 'string > 0',
  verdict: "'accept' | 'revise' | 'reject' | 'abandon'",
  'notes?': 'string > 0',
});
