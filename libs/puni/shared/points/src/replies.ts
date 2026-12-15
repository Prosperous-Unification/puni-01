import { type } from 'arktype';
import { finderProofSchema } from './proof';
import { relationKindNames } from './relations';

const text = 'string > 0';

const option = type({
  '+': 'reject',
  id: text,
  text,
  consequences: text,
  effect: "'change' | 'none'",
  reversible: 'boolean',
});

export const pointCandidateSchema = type({
  '+': 'reject',
  kind: "'bug' | 'improvement' | 'decision' | 'question'",
  title: text,
  criteria: 'string[]',
  evidence: 'string[]',
  options: option.array(),
});

export const findReplySchema = type({
  '+': 'reject',
  run: 'number.integer',
  candidates: pointCandidateSchema.array(),
});

/** For a code review's `find-code`: a candidate may carry a proof, whose tests refuse a `run`, which only the prove task writes. */
export const codeFindReplySchema = type({
  '+': 'reject',
  run: 'number.integer',
  candidates: pointCandidateSchema
    .merge({ 'proof?': finderProofSchema })
    .onUndeclaredKey('reject')
    .array(),
});

/** Two optional fields, for some agents can be held to no union. */
export const mergeReplySchema = type({
  '+': 'reject',
  duplicates: type({
    '+': 'reject',
    candidate: 'number.integer',
    'point?': 'string',
    'earlier?': 'number.integer',
  }).array(),
});

export const scoreReplySchema = type({
  '+': 'reject',
  scores: type({
    '+': 'reject',
    point: text,
    impact: 'number.integer',
    rationale: text,
    weights: type({ '+': 'reject', option: text, weight: 'number.integer' }).array(),
    other: 'number.integer',
  }).array(),
});

export const applyClaims = {
  applied: type({ '+': 'reject', point: text, at: text }).array(),
  cannot: type({ '+': 'reject', point: text, why: text }).array(),
} as const;

export const verifyReplySchema = type({
  '+': 'reject',
  digest: text,
  checks: type({ '+': 'reject', point: text, holds: 'boolean', evidence: text }).array(),
  noticed: pointCandidateSchema.array(),
});

/**
 * `held` overrules a verifier that found its change missing: the owner holds the draft as it is.
 * `said` is whose answer it is: the owner's own `words`, or a `reading` of them, which is a delegate's.
 */
export const ownerDecisionSchema = type({
  '+': 'reject',
  point: text,
  outcome: "'chosen' | 'other' | 'dismissed' | 'deferred' | 'held'",
  'option?': 'string',
  'text?': 'string',
  reason: text,
  'said?': "'words' | 'reading'",
});

export const relationReplySchema = type({
  '+': 'reject',
  kind: type.enumerated(...relationKindNames),
  to: text,
  'option?': text,
  'toOption?': text,
  why: text,
});

export const relatedCandidate = pointCandidateSchema
  .merge({ 'relations?': relationReplySchema.array() })
  .onUndeclaredKey('reject');
