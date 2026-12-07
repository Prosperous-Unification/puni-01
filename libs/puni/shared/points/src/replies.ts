import { type } from 'arktype';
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

/** A point as an agent proposes it, before it has an id: its kind, title, criteria, evidence and options. */
export const pointCandidateSchema = type({
  '+': 'reject',
  kind: "'bug' | 'improvement' | 'decision' | 'question'",
  title: text,
  criteria: 'string[]',
  evidence: 'string[]',
  options: option.array(),
});

/** What a finder replies: the run it answers, as its input names it, and the points it found. */
export const findReplySchema = type({
  '+': 'reject',
  run: 'number.integer',
  candidates: pointCandidateSchema.array(),
});

/**
 * What a merger replies: for each candidate that repeats another, by its place from 1, the known
 * `point` it repeats or the `earlier` candidate's place. Two optional fields, for some agents can
 * be held to no union.
 */
export const mergeReplySchema = type({
  '+': 'reject',
  duplicates: type({
    '+': 'reject',
    candidate: 'number.integer',
    'point?': 'string',
    'earlier?': 'number.integer',
  }).array(),
});

/** What a scorer replies: each point's impact and why, and whole-number weights for its options and any other answer. */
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

/** What an applier says of each decided change: where it was made, or why it cannot be. */
export const applyClaims = {
  applied: type({ '+': 'reject', point: text, at: text }).array(),
  cannot: type({ '+': 'reject', point: text, why: text }).array(),
} as const;

/** What a verifier replies: the digest of its input, whether each decided change is there, and any new problem the changes made. */
export const verifyReplySchema = type({
  '+': 'reject',
  digest: text,
  checks: type({ '+': 'reject', point: text, holds: 'boolean', evidence: text }).array(),
  noticed: pointCandidateSchema.array(),
});

/**
 * One decision of the owner about a point. `held` keeps the point's resolution and overrules a
 * verifier that found its change missing: the owner holds the draft as it is.
 */
export const ownerDecisionSchema = type({
  '+': 'reject',
  point: text,
  outcome: "'chosen' | 'other' | 'dismissed' | 'deferred' | 'held'",
  'option?': 'string',
  'text?': 'string',
  reason: text,
});

/** A relation as an agent proposes it on a point: see `PuniPointRelation`. */
export const relationReplySchema = type({
  '+': 'reject',
  kind: type.enumerated(...relationKindNames),
  to: text,
  'option?': text,
  'toOption?': text,
  why: text,
});

/** A point as an agent proposes it together with the relations it holds to others. */
export const relatedCandidate = pointCandidateSchema
  .merge({ 'relations?': relationReplySchema.array() })
  .onUndeclaredKey('reject');
