import { type } from 'arktype';
import {
  countFromOneSchemaText,
  impactSchemaText,
  shareSchemaText,
} from '@puni-monorepo/shared-points';
import {
  acceptanceSchema,
  countFromZeroSchemaText,
  draftedFields,
  recordRefSchema,
  recordValuesSchema,
  type PuniDeepReadonly,
  textSchemaText,
  traceSchema,
} from './document-parts';

const texts = type(textSchemaText).array();
const number = type(/^\d+(?:\.\d+)*$/u);
const numbers = number.array();
const amount = 'number >= 0';

/** What every form of work item holds, beside its traces and estimates. */
export const workItemFields = {
  '+': 'reject',
  number,
  name: textSchemaText,
  type: type(textSchemaText).or('null'),
  notes: 'string',
  evidence: texts,
  delivery: "'pr' | 'record' | 'operation'",
  dependsOn: numbers,
  priority: type(countFromOneSchemaText).or('null'),
} as const;

/** What every form of draft holds, beside its work items. */
export const draftFields = {
  '+': 'reject',
  record: recordValuesSchema,
  goal: textSchemaText,
  steps: type({ '+': 'reject', code: textSchemaText, title: textSchemaText }).array(),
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
    reason: textSchemaText,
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
      step: textSchemaText,
      optimistic: amount,
      realistic: amount,
      pessimistic: amount,
      'tokens?': countFromZeroSchemaText,
    }).array(),
  }).array(),
  openQuestions: type({
    '+': 'reject',
    question: textSchemaText,
    decider: textSchemaText,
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
  reason: textSchemaText,
} as const;

/** A `PuniWorkflowPoint` of the points library, as a plan keeps it. */
export const pointFields = {
  '+': 'reject',
  id: /^f-[1-9]\d*$/u,
  kind: "'bug' | 'improvement' | 'decision' | 'question'",
  title: textSchemaText,
  criteria: texts,
  evidence: texts,
  options: type({
    '+': 'reject',
    id: textSchemaText,
    text: textSchemaText,
    consequences: textSchemaText,
    effect: "'change' | 'none'",
    reversible: 'boolean',
  }).array(),
  'impact?': type(impactSchemaText).or('undefined'),
  'rationale?': 'string | undefined',
  'forecast?': type({ '+': 'reject', option: textSchemaText, chance: shareSchemaText })
    .array()
    .or('undefined'),
  'recommended?': 'string | undefined',
  'confidence?': type(shareSchemaText).or('undefined'),
  'resolution?': type({ ...resolutionFields, by: "'owner' | 'rule'" }).or('undefined'),
  'reopened?': 'string | undefined',
  'inDraft?': texts.or('undefined'),
  'verification?': type({
    '+': 'reject',
    holds: 'boolean',
    evidence: textSchemaText,
    draft: textSchemaText,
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
  .or({ ...common, outcome: "'abandoned' | 'conflict'", reason: textSchemaText, 'plan?': draft });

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
