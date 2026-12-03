import { recordReply, reviewReply, tracesReply } from '@puni-monorepo/shared-drafting';
import {
  applyClaims,
  findReply,
  mergeReply,
  ownerDecision,
  scoreReply,
  verifyReply,
} from '@puni-monorepo/shared-points';
import { type } from 'arktype';

const text = 'string > 0';
const texts = type(text).array();
const threePoints = { optimistic: 'number', realistic: 'number', pessimistic: 'number' } as const;

/**
 * A whole plan. Numbers and figures are plain here, since some agents can be held to no pattern and
 * no range; they are judged as the document keeps them. A type or priority left out is none.
 */
const draft = type({
  '+': 'reject',
  record: recordReply,
  goal: text,
  steps: type({ '+': 'reject', code: text, title: text }).array(),
  estimating: type({
    '+': 'reject',
    method: "'pert' | 'optimistic' | 'realistic' | 'pessimistic'",
    pertWeights: type({ '+': 'reject', ...threePoints }),
    rounding: "'exact' | 'floor' | 'round' | 'ceil'",
    depReach: "'whole-item' | 'anchor-slice'",
  }),
  workItems: type({
    '+': 'reject',
    number: text,
    name: text,
    'type?': text,
    notes: 'string',
    traces: tracesReply,
    evidence: texts,
    delivery: "'pr' | 'record' | 'operation'",
    estimates: type({ '+': 'reject', step: text, ...threePoints, 'tokens?': 'number' }).array(),
    dependsOn: texts,
    'priority?': 'number',
  }).array(),
  dispositions: type({
    '+': 'reject',
    from: type({
      '+': 'reject',
      ref: type({ '+': 'reject', path: text, digest: text }),
      'workItem?': text,
    }),
    outcome: "'became' | 'dropped' | 'done'",
    items: texts,
    reason: text,
  }).array(),
  openQuestions: type({ '+': 'reject', question: text, decider: text, blocks: texts }).array(),
});

/** The parsed draft of a plan. */
export type PlanDraftReply = typeof draft.infer;

/**
 * The reply schema of each node. `draft` replies the whole plan, and for each change it was asked to
 * make, where that is or why it cannot be; `review` may decide points. Every object is closed and
 * none is a union, so any agent can be held to it.
 */
export const planReplies = {
  draft: type({
    '+': 'reject',
    draft,
    'applied?': applyClaims.applied,
    'cannot?': applyClaims.cannot,
  }),
  find: findReply,
  merge: mergeReply,
  score: scoreReply,
  verify: verifyReply,
  review: type({ '...': reviewReply, '+': 'reject', 'decisions?': ownerDecision.array() }),
} as const;

/** The parsed reply of each node. */
export type PlanReply = {
  readonly [Node in keyof typeof planReplies]: (typeof planReplies)[Node]['infer'];
};
