import { impactSchemaText, shareSchemaText } from '@puni-monorepo/shared-points';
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

/**
 * The reply of the final review: each finding as a review record holds it (its title, the
 * criteria it fails, its evidence, the improvement, its impact and why), whether the plan
 * requires it, and the commit it is seen at, if it is.
 */
export const buildFinalReviewReplySchema = type({
  '+': 'reject',
  findings: type({
    '+': 'reject',
    title: 'string > 0',
    criteria: 'string[] > 0',
    evidence: 'string[] > 0',
    improvement: 'string > 0',
    impact: impactSchemaText,
    rationale: 'string > 0',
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
