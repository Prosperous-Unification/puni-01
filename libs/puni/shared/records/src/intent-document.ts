import { type } from 'arktype';
import { impactSchemaText, shareSchemaText } from '@puni-monorepo/shared-points';
import {
  acceptanceSchema,
  draftedFields,
  questionIdSchema,
  recordValuesSchema,
  type PuniDeepReadonly,
  textSchemaText,
  traceSchema,
} from './document-parts';

const change = "'add' | 'modify' | 'remove'";
const texts = type(textSchemaText).array();

/** What is to change and how, as its owner reviewed it. */
const draft = type({
  '+': 'reject',
  record: recordValuesSchema,
  problem: textSchemaText,
  outcome: textSchemaText,
  requirements: type({
    '+': 'reject',
    id: /^R[1-9]\d*$/u,
    statement: textSchemaText,
    priority: "'must' | 'should' | 'could'",
    change,
    affects: texts,
    scenarios: type({
      '+': 'reject',
      given: textSchemaText,
      when: textSchemaText,
      then: textSchemaText,
    }).array(),
    traces: traceSchema.array(),
  }).array(),
  nonGoals: type({
    '+': 'reject',
    id: /^N[1-9]\d*$/u,
    statement: textSchemaText,
    traces: traceSchema.array(),
  }).array(),
  constraints: type({
    '+': 'reject',
    id: /^C[1-9]\d*$/u,
    statement: textSchemaText,
    traces: traceSchema.array(),
  }).array(),
  design: {
    '+': 'reject',
    overview: textSchemaText,
    components: type({
      '+': 'reject',
      name: textSchemaText,
      responsibility: textSchemaText,
      change,
      paths: texts,
    }).array(),
    interfaces: type({ '+': 'reject', name: textSchemaText, shape: textSchemaText }).array(),
    decisions: type({
      '+': 'reject',
      id: /^D[1-9]\d*$/u,
      choice: textSchemaText,
      because: textSchemaText,
      rejected: texts,
      reversible: 'boolean',
      traces: traceSchema.array(),
    }).array(),
  },
  risks: type({
    '+': 'reject',
    risk: textSchemaText,
    likelihood: shareSchemaText,
    impact: impactSchemaText,
    mitigation: textSchemaText,
  }).array(),
  assumptions: type({
    '+': 'reject',
    statement: textSchemaText,
    ifWrong: textSchemaText,
    reopenedBy: textSchemaText,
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
  'group?': textSchemaText,
  goal: textSchemaText,
  direction: 'string',
  basis: type({
    '+': 'reject',
    question: questionIdSchema,
    text: textSchemaText,
    'impact?': impactSchemaText,
    by: "'owner' | 'assumption'",
    answer: textSchemaText,
    'note?': textSchemaText,
  })
    .or({
      '+': 'reject',
      question: questionIdSchema,
      text: textSchemaText,
      'impact?': impactSchemaText,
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
  .or({ ...common, outcome: "'abandoned' | 'conflict'", reason: textSchemaText, 'intent?': draft });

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
