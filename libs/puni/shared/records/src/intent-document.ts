import { type } from 'arktype';
import {
  acceptance,
  drafted,
  impact,
  questionId,
  recordValues,
  share,
  type Stored,
  text,
  trace,
} from './document-parts';

const change = "'add' | 'modify' | 'remove'";
const texts = type(text).array();

/** What is to change and how, as its owner reviewed it. */
const draft = type({
  '+': 'reject',
  record: recordValues,
  problem: text,
  outcome: text,
  requirements: type({
    '+': 'reject',
    id: /^R[1-9]\d*$/u,
    statement: text,
    priority: "'must' | 'should' | 'could'",
    change,
    affects: texts,
    scenarios: type({ '+': 'reject', given: text, when: text, then: text }).array(),
    traces: trace.array(),
  }).array(),
  nonGoals: type({
    '+': 'reject',
    id: /^N[1-9]\d*$/u,
    statement: text,
    traces: trace.array(),
  }).array(),
  constraints: type({
    '+': 'reject',
    id: /^C[1-9]\d*$/u,
    statement: text,
    traces: trace.array(),
  }).array(),
  design: {
    '+': 'reject',
    overview: text,
    components: type({
      '+': 'reject',
      name: text,
      responsibility: text,
      change,
      paths: texts,
    }).array(),
    interfaces: type({ '+': 'reject', name: text, shape: text }).array(),
    decisions: type({
      '+': 'reject',
      id: /^D[1-9]\d*$/u,
      choice: text,
      because: text,
      rejected: texts,
      reversible: 'boolean',
      traces: trace.array(),
    }).array(),
  },
  risks: type({
    '+': 'reject',
    risk: text,
    likelihood: share,
    impact,
    mitigation: text,
  }).array(),
  assumptions: type({ '+': 'reject', statement: text, ifWrong: text, reopenedBy: text }).array(),
});

/** What is to change and how. */
export type IntentDraft = Stored<typeof draft.infer>;

/**
 * `goal`, `direction` and `basis` copy what the inspection was about, where it led, and its questions
 * with their answers, so an intent reads without it. A question nobody answered has no answer, and
 * one never scored has no impact. `group` is the id of the group of plans it replaces, where the
 * inspection groups plans.
 */
const common = {
  ...drafted,
  schema: "'puni.intent/1'",
  'group?': text,
  goal: text,
  direction: 'string',
  basis: type({
    '+': 'reject',
    question: questionId,
    text,
    'impact?': impact,
    by: "'owner' | 'assumption'",
    answer: text,
    'note?': text,
  })
    .or({ '+': 'reject', question: questionId, text, 'impact?': impact, by: "'nobody'" })
    .array(),
} as const;

/**
 * The data of an `intent` record, version 1: the change an inspection led to. It checks shape alone,
 * as `inspectionDocument` does.
 */
export const intentDocument = type({ ...common, outcome: "'accepted'", intent: draft, acceptance })
  .or({ ...common, outcome: "'rejected'", intent: draft })
  .or({ ...common, outcome: "'abandoned' | 'conflict'", reason: text, 'intent?': draft });

/** The data of an `intent` record. */
export type IntentDocument = Stored<typeof intentDocument.infer>;

/** `value` as an intent document, or what is wrong with it. */
export function judgeIntentDocument(
  value: unknown,
): { readonly document: IntentDocument } | { readonly problem: string } {
  const document = intentDocument(value);
  return document instanceof type.errors ? { problem: document.summary } : { document };
}

/** `value` as the draft an intent document can hold, or what is wrong with it. */
export function judgeIntentDraft(
  value: unknown,
): { readonly draft: IntentDraft } | { readonly problem: string } {
  const judged = draft(value);
  return judged instanceof type.errors ? { problem: judged.summary } : { draft: judged };
}
