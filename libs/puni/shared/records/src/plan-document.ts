import { type } from 'arktype';
import {
  acceptance,
  count,
  drafted,
  impact,
  ordinal,
  recordRef,
  recordValues,
  share,
  type Stored,
  text,
  trace,
} from './document-parts';

const texts = type(text).array();
const number = type(/^\d+(?:\.\d+)*$/u);
const numbers = number.array();
const amount = 'number >= 0';

/** What every form of work item holds, beside its traces and estimates. */
export const workItemFields = {
  '+': 'reject',
  number,
  name: text,
  type: type(text).or('null'),
  notes: 'string',
  evidence: texts,
  delivery: "'pr' | 'record' | 'operation'",
  dependsOn: numbers,
  priority: type(ordinal).or('null'),
} as const;

/** What every form of draft holds, beside its work items. */
export const draftFields = {
  '+': 'reject',
  record: recordValues,
  goal: text,
  steps: type({ '+': 'reject', code: text, title: text }).array(),
  estimating: {
    '+': 'reject',
    method: "'pert' | 'optimistic' | 'realistic' | 'pessimistic'",
    pertWeights: { '+': 'reject', optimistic: amount, realistic: amount, pessimistic: amount },
    rounding: "'exact' | 'floor' | 'round' | 'ceil'",
    depReach: "'whole-item' | 'anchor-slice'",
  },
  dispositions: type({
    '+': 'reject',
    from: { '+': 'reject', ref: recordRef, 'workItem?': number },
    outcome: "'became' | 'dropped' | 'done'",
    items: numbers,
    reason: text,
  }).array(),
} as const;

/** The work to do, as its owner reviewed it. A work item's number is its identity and never changes. */
const draft = type({
  ...draftFields,
  workItems: type({
    ...workItemFields,
    traces: trace.array(),
    estimates: type({
      '+': 'reject',
      step: text,
      optimistic: amount,
      realistic: amount,
      pessimistic: amount,
      'tokens?': count,
    }).array(),
  }).array(),
  openQuestions: type({ '+': 'reject', question: text, decider: text, blocks: numbers }).array(),
});

/** What a resolution of a point holds, but for who made it, which each data version names. */
export const resolutionFields = {
  '+': 'reject',
  outcome: "'chosen' | 'other' | 'dismissed' | 'deferred' | 'noted'",
  'option?': 'string | undefined',
  'text?': 'string | undefined',
  effect: "'change' | 'none'",
  'undo?': 'true | undefined',
  'removed?': texts.or('undefined'),
  'replaces?': texts.or('undefined'),
  reason: text,
} as const;

/** A `Point` of the points library, as a plan keeps it. */
export const pointFields = {
  '+': 'reject',
  id: /^f-[1-9]\d*$/u,
  kind: "'bug' | 'improvement' | 'decision' | 'question'",
  title: text,
  criteria: texts,
  evidence: texts,
  options: type({
    '+': 'reject',
    id: text,
    text,
    consequences: text,
    effect: "'change' | 'none'",
    reversible: 'boolean',
  }).array(),
  'impact?': type(impact).or('undefined'),
  'rationale?': 'string | undefined',
  'forecast?': type({ '+': 'reject', option: text, chance: share }).array().or('undefined'),
  'recommended?': 'string | undefined',
  'confidence?': type(share).or('undefined'),
  'resolution?': type({ ...resolutionFields, by: "'owner' | 'rule'" }).or('undefined'),
  'reopened?': 'string | undefined',
  'inDraft?': texts.or('undefined'),
  'verification?': type({ '+': 'reject', holds: 'boolean', evidence: text, draft: text }).or(
    'undefined',
  ),
} as const;

const point = type(pointFields);

/**
 * `stress` is the stress test of the draft: `off`, or the points it raised. `unchecked` is the plans
 * it replaces that hold no data, so whether its dispositions cover all their items was not checked.
 */
const common = {
  ...drafted,
  schema: "'puni.plan/1'",
  unchecked: recordRef.array(),
  stress: type("'off'").or({ '+': 'reject', points: point.array() }),
} as const;

/**
 * The data of a `plan` record, version 1: the work that delivers an intent. It checks shape alone,
 * as `inspectionDocument` does.
 */
export const planDocument = type({ ...common, outcome: "'accepted'", plan: draft, acceptance })
  .or({ ...common, outcome: "'rejected'", plan: draft })
  .or({ ...common, outcome: "'abandoned' | 'conflict'", reason: text, 'plan?': draft });

/** The data of a `plan` record. */
export type PlanDocument = Stored<typeof planDocument.infer>;

/** The work to do. */
export type PlanDraft = Stored<typeof draft.infer>;

/** `value` as a plan document, or what is wrong with it. */
export function judgePlanDocument(
  value: unknown,
): { readonly document: PlanDocument } | { readonly problem: string } {
  const document = planDocument(value);
  return document instanceof type.errors ? { problem: document.summary } : { document };
}

/** `value` as the draft a plan document can hold, or what is wrong with it. */
export function judgePlanDraft(
  value: unknown,
): { readonly draft: PlanDraft } | { readonly problem: string } {
  const judged = draft(value);
  return judged instanceof type.errors ? { problem: judged.summary } : { draft: judged };
}
