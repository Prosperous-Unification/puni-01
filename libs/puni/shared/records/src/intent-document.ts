import { type } from 'arktype';
import {
  acceptanceSchema,
  draftedFields,
  impactSchema,
  questionIdSchema,
  recordValuesSchema,
  shareSchema,
  type PuniDeepReadonly,
  textSchema,
  traceSchema,
} from './document-parts';

const change = "'add' | 'modify' | 'remove'";
const texts = type(textSchema).array();

/** What is to change and how, as its owner reviewed it. */
const draft = type({
  '+': 'reject',
  record: recordValuesSchema,
  problem: textSchema,
  outcome: textSchema,
  requirements: type({
    '+': 'reject',
    id: /^R[1-9]\d*$/u,
    statement: textSchema,
    priority: "'must' | 'should' | 'could'",
    change,
    affects: texts,
    scenarios: type({
      '+': 'reject',
      given: textSchema,
      when: textSchema,
      then: textSchema,
    }).array(),
    traces: traceSchema.array(),
  }).array(),
  nonGoals: type({
    '+': 'reject',
    id: /^N[1-9]\d*$/u,
    statement: textSchema,
    traces: traceSchema.array(),
  }).array(),
  constraints: type({
    '+': 'reject',
    id: /^C[1-9]\d*$/u,
    statement: textSchema,
    traces: traceSchema.array(),
  }).array(),
  design: {
    '+': 'reject',
    overview: textSchema,
    components: type({
      '+': 'reject',
      name: textSchema,
      responsibility: textSchema,
      change,
      paths: texts,
    }).array(),
    interfaces: type({ '+': 'reject', name: textSchema, shape: textSchema }).array(),
    decisions: type({
      '+': 'reject',
      id: /^D[1-9]\d*$/u,
      choice: textSchema,
      because: textSchema,
      rejected: texts,
      reversible: 'boolean',
      traces: traceSchema.array(),
    }).array(),
  },
  risks: type({
    '+': 'reject',
    risk: textSchema,
    likelihood: shareSchema,
    impact: impactSchema,
    mitigation: textSchema,
  }).array(),
  assumptions: type({
    '+': 'reject',
    statement: textSchema,
    ifWrong: textSchema,
    reopenedBy: textSchema,
  }).array(),
});

/** What is to change and how. */
export type PuniIntentDraft = PuniDeepReadonly<typeof draft.infer>;

/**
 * `goal`, `direction` and `basis` copy what the inspection was about, where it led, and its questions
 * with their answers, so an intent reads without it. A question nobody answered has no answer, and
 * one never scored has no impact. `group` is the id of the group of plans it replaces, where the
 * inspection groups plans.
 */
const common = {
  ...draftedFields,
  schema: "'puni.intent/1'",
  'group?': textSchema,
  goal: textSchema,
  direction: 'string',
  basis: type({
    '+': 'reject',
    question: questionIdSchema,
    text: textSchema,
    'impact?': impactSchema,
    by: "'owner' | 'assumption'",
    answer: textSchema,
    'note?': textSchema,
  })
    .or({
      '+': 'reject',
      question: questionIdSchema,
      text: textSchema,
      'impact?': impactSchema,
      by: "'nobody'",
    })
    .array(),
} as const;

/**
 * The data of an `intent` record, version 1: the change an inspection led to. It checks shape alone,
 * as `inspectionDocument` does.
 */
export const intentDocumentSchema = type({
  ...common,
  outcome: "'accepted'",
  intent: draft,
  acceptance: acceptanceSchema,
})
  .or({ ...common, outcome: "'rejected'", intent: draft })
  .or({ ...common, outcome: "'abandoned' | 'conflict'", reason: textSchema, 'intent?': draft });

/** The data of an `intent` record. */
export type PuniIntentDocument = PuniDeepReadonly<typeof intentDocumentSchema.infer>;

/** `value` as an intent document, or what is wrong with it. */
export function judgeIntentDocument(
  value: unknown,
): { readonly document: PuniIntentDocument } | { readonly problem: string } {
  const document = intentDocumentSchema(value);
  return document instanceof type.errors ? { problem: document.summary } : { document };
}

/** `value` as the draft an intent document can hold, or what is wrong with it. */
export function judgeIntentDraft(
  value: unknown,
): { readonly draft: PuniIntentDraft } | { readonly problem: string } {
  const judged = draft(value);
  return judged instanceof type.errors ? { problem: judged.summary } : { draft: judged };
}
