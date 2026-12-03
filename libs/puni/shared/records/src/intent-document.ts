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

/** `basis` copies the inspection's questions and their answers, so an intent reads without it. */
const common = {
  ...drafted,
  schema: "'puni.intent/1'",
  basis: type({
    '+': 'reject',
    question: questionId,
    answer: text,
    by: "'owner' | 'assumption'",
  }).array(),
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
