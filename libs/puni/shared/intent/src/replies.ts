import { reviewReply } from '@puni-monorepo/shared-drafting';
import { type } from 'arktype';

const text = 'string > 0';
const texts = type(text).array();
const change = "'add' | 'modify' | 'remove'";

const traces = type({
  '+': 'reject',
  kind: "'goal' | 'question' | 'constraint' | 'requirement' | 'decision'",
  'id?': text,
}).array();
const statements = type({ '+': 'reject', id: text, statement: text, traces }).array();

/**
 * What `draft` replies: the whole intent. Ids and figures are plain here, since some agents can be
 * held to no pattern and no range; they are judged as the document keeps them.
 */
export const intentDraftReply = type({
  '+': 'reject',
  record: type({ '+': 'reject', title: text, topics: text, summary: text }),
  problem: text,
  outcome: text,
  requirements: type({
    '+': 'reject',
    id: text,
    statement: text,
    priority: "'must' | 'should' | 'could'",
    change,
    affects: texts,
    scenarios: type({ '+': 'reject', given: text, when: text, then: text }).array(),
    traces,
  }).array(),
  nonGoals: statements,
  constraints: statements,
  design: type({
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
      id: text,
      choice: text,
      because: text,
      rejected: texts,
      reversible: 'boolean',
      traces,
    }).array(),
  }),
  risks: type({
    '+': 'reject',
    risk: text,
    likelihood: 'number',
    impact: 'number.integer',
    mitigation: text,
  }).array(),
  assumptions: type({ '+': 'reject', statement: text, ifWrong: text, reopenedBy: text }).array(),
});

/** The parsed reply of `draft`. */
export type IntentDraftReply = typeof intentDraftReply.infer;

/** The reply schema of each node. Every object is closed and none is a union, so any agent can be held to it. */
export const intentReplies = { draft: intentDraftReply, review: reviewReply } as const;
