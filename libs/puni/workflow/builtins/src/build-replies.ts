import { percentSchemaText } from '@puni-monorepo/shared-points';
import { type } from 'arktype';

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

export const buildLeafScoreReplySchema = type({
  '+': 'reject',
  confidence: percentSchemaText,
  reason: 'string > 0',
});

/** `workflow describe` does not list these rounds; each schema is strict, so an agent that holds a reply to it can take it. */
export const buildHostReplies = {
  leaf: buildLeafReplySchema.toJsonSchema(),
  'score-leaf': buildLeafScoreReplySchema.toJsonSchema(),
} as const;
