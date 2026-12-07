import { type } from 'arktype';
import {
  acceptanceSchema,
  countFromZeroSchema,
  draftedFields,
  impactSchema,
  ordinalSchema,
  recordRefSchema,
  recordValuesSchema,
  shareSchema,
  type PuniDeepReadonly,
  textSchema,
  traceSchema,
} from './document-parts';

const texts = type(textSchema).array();
const number = type(/^\d+(?:\.\d+)*$/u);
const numbers = number.array();
const amount = 'number >= 0';

/** What every form of work item holds, beside its traces and estimates. */
export const workItemFields = {
  '+': 'reject',
  number,
  name: textSchema,
  type: type(textSchema).or('null'),
  notes: 'string',
  evidence: texts,
  delivery: "'pr' | 'record' | 'operation'",
  dependsOn: numbers,
  priority: type(ordinalSchema).or('null'),
} as const;

/** What every form of draft holds, beside its work items. */
export const draftFields = {
  '+': 'reject',
  record: recordValuesSchema,
  goal: textSchema,
  steps: type({ '+': 'reject', code: textSchema, title: textSchema }).array(),
  estimating: {
    '+': 'reject',
    method: "'pert' | 'optimistic' | 'realistic' | 'pessimistic'",
    pertWeights: { '+': 'reject', optimistic: amount, realistic: amount, pessimistic: amount },
    rounding: "'exact' | 'floor' | 'round' | 'ceil'",
    depReach: "'whole-item' | 'anchor-slice'",
  },
  dispositions: type({
    '+': 'reject',
    from: { '+': 'reject', ref: recordRefSchema, 'workItem?': number },
    outcome: "'became' | 'dropped' | 'done'",
    items: numbers,
    reason: textSchema,
  }).array(),
} as const;

/** The work to do, as its owner reviewed it. A work item's number is its identity and never changes. */
const draft = type({
  ...draftFields,
  workItems: type({
    ...workItemFields,
    traces: traceSchema.array(),
    estimates: type({
      '+': 'reject',
      step: textSchema,
      optimistic: amount,
      realistic: amount,
      pessimistic: amount,
      'tokens?': countFromZeroSchema,
    }).array(),
  }).array(),
  openQuestions: type({
    '+': 'reject',
    question: textSchema,
    decider: textSchema,
    blocks: numbers,
  }).array(),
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
  reason: textSchema,
} as const;

/** A `PuniWorkflowPoint` of the points library, as a plan keeps it. */
export const pointFields = {
  '+': 'reject',
  id: /^f-[1-9]\d*$/u,
  kind: "'bug' | 'improvement' | 'decision' | 'question'",
  title: textSchema,
  criteria: texts,
  evidence: texts,
  options: type({
    '+': 'reject',
    id: textSchema,
    text: textSchema,
    consequences: textSchema,
    effect: "'change' | 'none'",
    reversible: 'boolean',
  }).array(),
  'impact?': type(impactSchema).or('undefined'),
  'rationale?': 'string | undefined',
  'forecast?': type({ '+': 'reject', option: textSchema, chance: shareSchema })
    .array()
    .or('undefined'),
  'recommended?': 'string | undefined',
  'confidence?': type(shareSchema).or('undefined'),
  'resolution?': type({ ...resolutionFields, by: "'owner' | 'rule'" }).or('undefined'),
  'reopened?': 'string | undefined',
  'inDraft?': texts.or('undefined'),
  'verification?': type({
    '+': 'reject',
    holds: 'boolean',
    evidence: textSchema,
    draft: textSchema,
  }).or('undefined'),
} as const;

const point = type(pointFields);

/**
 * `stress` is the stress test of the draft: `off`, or the points it raised. `unchecked` is the plans
 * it replaces that hold no data, so whether its dispositions cover all their items was not checked.
 */
const common = {
  ...draftedFields,
  schema: "'puni.plan/1'",
  unchecked: recordRefSchema.array(),
  stress: type("'off'").or({ '+': 'reject', points: point.array() }),
} as const;

/**
 * The data of a `plan` record, version 1: the work that delivers an intent. It checks shape alone,
 * as `inspectionDocument` does.
 */
export const planDocumentSchema = type({
  ...common,
  outcome: "'accepted'",
  plan: draft,
  acceptance: acceptanceSchema,
})
  .or({ ...common, outcome: "'rejected'", plan: draft })
  .or({ ...common, outcome: "'abandoned' | 'conflict'", reason: textSchema, 'plan?': draft });

/** The data of a `plan` record. */
export type PuniPlanDocument = PuniDeepReadonly<typeof planDocumentSchema.infer>;

/** The work to do. */
export type PuniPlanDraft = PuniDeepReadonly<typeof draft.infer>;

/** `value` as a plan document, or what is wrong with it. */
export function judgePlanDocument(
  value: unknown,
): { readonly document: PuniPlanDocument } | { readonly problem: string } {
  const document = planDocumentSchema(value);
  return document instanceof type.errors ? { problem: document.summary } : { document };
}

/** `value` as the draft a plan document can hold, or what is wrong with it. */
export function judgePlanDraft(
  value: unknown,
): { readonly draft: PuniPlanDraft } | { readonly problem: string } {
  const judged = draft(value);
  return judged instanceof type.errors ? { problem: judged.summary } : { draft: judged };
}
