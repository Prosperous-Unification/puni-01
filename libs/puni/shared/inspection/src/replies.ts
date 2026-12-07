import { scoreReplySchema } from '@puni-monorepo/shared-points';
import { recordValuesSchema } from '@puni-monorepo/shared-records';
import { type } from 'arktype';

const text = 'string > 0';
const texts = type(text).array();

const option = type({
  '+': 'reject',
  id: text,
  text,
  consequences: text,
  effect: "'change' | 'none'",
  reversible: 'boolean',
  'groups?': type({
    '+': 'reject',
    id: text,
    sources: type({ '+': 'reject', path: text, digest: text }).array(),
    'keep?': 'true',
  }).array(),
});

const question = type({
  '+': 'reject',
  id: text,
  text,
  facts: texts,
  assumes: texts,
  options: option.array(),
});

const revision = type({
  '+': 'reject',
  question: text,
  kind: "'clarify' | 'add-option' | 'moot'",
  text,
  'option?': option,
});

export const askReplySchema = type({
  '+': 'reject',
  facts: type({
    '+': 'reject',
    id: text,
    statement: text,
    sources: type({
      '+': 'reject',
      kind: "'file' | 'record' | 'command' | 'url'",
      at: text,
      'digest?': text,
      'lines?': text,
      'observed?': text,
    }).array(),
  }).array(),
  questions: question.array(),
  revisions: revision.array(),
  saturated: 'boolean',
  'stuck?': text,
});

export const assessReplySchema = type({
  '+': 'reject',
  scores: scoreReplySchema.get('scores'),
  direction: type({ '+': 'reject', rationale: text, risks: texts }),
});

export const interviewReplySchema = type({
  '+': 'reject',
  answers: type({
    '+': 'reject',
    id: text,
    ticket: 'number.integer',
    question: text,
    version: 'number.integer',
    'choice?': text,
    'other?': text,
    'note?': text,
  }).array(),
  defer: type({
    '+': 'reject',
    id: text,
    ticket: 'number.integer',
    question: text,
    version: 'number.integer',
  }).array(),
  'order?': texts,
  'finish?': type({
    '+': 'reject',
    ticket: 'number.integer',
    verdict: "'proceed' | 'reject' | 'abandon'",
    reason: text,
  }),
  /** The answers file holds the line, never what it says: no record may. */
  'withheld?': type({
    '+': 'reject',
    line: 'number.integer',
    ticket: 'number.integer',
    code: "'host-path' | 'credential' | 'address'",
  }).array(),
});

export const reassessReplySchema = type({
  '+': 'reject',
  covers: texts,
  revisions: revision.array(),
  questions: question.array(),
  changes: type({ '+': 'reject', answer: text, changesPlan: 'boolean', why: text }).array(),
});

export const concludeReplySchema = type({
  '+': 'reject',
  verdict: "'proceed' | 'reject'",
  direction: text,
  record: recordValuesSchema,
});

/** Every object is closed and none is a union, so any agent can be held to it. */
export const inspectionReplies = {
  ask: askReplySchema,
  assess: assessReplySchema,
  interview: interviewReplySchema,
  reassess: reassessReplySchema,
  conclude: concludeReplySchema,
} as const;

export type PuniInspectionRepliesByNode = {
  readonly [Node in keyof typeof inspectionReplies]: (typeof inspectionReplies)[Node]['infer'];
};
