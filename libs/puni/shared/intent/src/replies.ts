import { reviewReplySchema, tracesReplySchema as traces } from '@puni-monorepo/shared-drafting';
import { recordValuesSchema } from '@puni-monorepo/shared-records';
import { type } from 'arktype';

const text = 'string > 0';
const texts = type(text).array();
const change = "'add' | 'modify' | 'remove'";

const statements = type({ '+': 'reject', id: text, statement: text, traces }).array();

/** Ids and figures are plain: some agents can be held to no pattern and no range. */
export const intentDraftReplySchema = type({
  '+': 'reject',
  record: recordValuesSchema,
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

export type PuniIntentDraftReply = typeof intentDraftReplySchema.infer;

export const intentReplies = { draft: intentDraftReplySchema, review: reviewReplySchema } as const;
