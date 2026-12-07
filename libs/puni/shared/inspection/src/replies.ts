import { scoreReplySchema } from '@puni-monorepo/shared-points';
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
  /** Only where the question asks which plans belong together. */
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
  /** The options of other questions this one takes to be chosen. */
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

const record = type({ '+': 'reject', title: text, topics: text, summary: text });

/** What `ask` replies: the facts it found, the questions they raise and what changes in earlier ones. */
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

/** What `assess` replies: the score of each question, in the form of the points library, and the direction. */
export const assessReplySchema = type({
  '+': 'reject',
  scores: scoreReplySchema.get('scores'),
  direction: type({ '+': 'reject', rationale: text, risks: texts }),
});

/** What the owner's interview replies: answers, deferrals and, once they are done, a verdict. */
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
  /** The ids of answers and deferrals in the order they were said; those it does not name come after. */
  'order?': texts,
  'finish?': type({
    '+': 'reject',
    ticket: 'number.integer',
    verdict: "'proceed' | 'reject' | 'abandon'",
    reason: text,
  }),
  /** What the answers file holds and no record may: its line, not what it says. */
  'withheld?': type({
    '+': 'reject',
    line: 'number.integer',
    ticket: 'number.integer',
    code: "'host-path' | 'credential' | 'address'",
  }).array(),
});

/** What `reassess` replies: what the owner's new answers change. */
export const reassessReplySchema = type({
  '+': 'reject',
  covers: texts,
  revisions: revision.array(),
  questions: question.array(),
  changes: type({ '+': 'reject', answer: text, changesPlan: 'boolean', why: text }).array(),
});

/** What `conclude` replies: the closing text and what the record is filed under. */
export const concludeReplySchema = type({
  '+': 'reject',
  verdict: "'proceed' | 'reject'",
  direction: text,
  record,
});

/** The reply schema of each node. Every object is closed and none is a union, so any agent can be held to it. */
export const inspectionReplies = {
  ask: askReplySchema,
  assess: assessReplySchema,
  interview: interviewReplySchema,
  reassess: reassessReplySchema,
  conclude: concludeReplySchema,
} as const;

/** The parsed reply of each node. */
export type PuniInspectionRepliesByNode = {
  readonly [Node in keyof typeof inspectionReplies]: (typeof inspectionReplies)[Node]['infer'];
};

/** The title, topics and summary a record is filed under. */
export type PuniInspectionRecordValues = typeof record.infer;
