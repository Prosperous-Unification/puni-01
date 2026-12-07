import { type } from 'arktype';

export const reviewReplySchema = type({
  '+': 'reject',
  digest: 'string > 0',
  verdict: "'accept' | 'revise' | 'reject' | 'abandon'",
  'notes?': 'string > 0',
});
