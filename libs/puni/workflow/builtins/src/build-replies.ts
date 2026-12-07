import { shareSchemaText } from '@puni-monorepo/shared-points';
import { type } from 'arktype';

/** The reply of a leaf's agent: the decisions it made that the plan did not. */
export const buildLeafReplySchema = type({
  '+': 'reject',
  points: type({
    '+': 'reject',
    question: 'string > 0',
    decision: 'string > 0',
    againstDesign: 'boolean',
    touches: 'string[]',
  }).array(),
});

/** The reply of the agent that scores a finished leaf. */
export const buildLeafScoreReplySchema = type({
  '+': 'reject',
  confidence: shareSchemaText,
  reason: 'string > 0',
});

/** The reply of the final review: what it found, whether each is required, and the commit it is seen at. */
export const buildFinalReviewReplySchema = type({
  '+': 'reject',
  findings: type({
    '+': 'reject',
    what: 'string > 0',
    required: 'boolean',
    'seen?': 'string',
  }).array(),
});

/**
 * The reply schemas of the rounds the build host performs inside its tasks, which `workflow
 * describe` does not list: each is strict, so an agent that holds a reply to its schema can take it.
 */
export const buildHostReplies = {
  leaf: buildLeafReplySchema.toJsonSchema(),
  'score-leaf': buildLeafScoreReplySchema.toJsonSchema(),
  review: buildFinalReviewReplySchema.toJsonSchema(),
} as const;
