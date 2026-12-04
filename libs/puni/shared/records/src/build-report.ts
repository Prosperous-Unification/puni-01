import { type } from 'arktype';
import { commit, digest, share, type Stored, text } from './document-parts';

const texts = type(text).array();

/** What one leaf of a build left: its commits or its cited result, and how it was taken. */
const builtLeaf = type({
  '+': 'reject',
  number: text,
  /** The commits that delivered a leaf that changes the repository. */
  'commits?': type(commit).array().atLeastLength(1),
  /** The result a `record` or `operation` leaf cites. */
  'cited?': text,
  /** The tests it named, each seen failing without the change and passing with it. */
  tests: texts,
  /** The documentation homes it named, each seen changed. */
  docs: texts,
  /** The scores another agent gave it, the fresh review's last. */
  scores: type(share).array(),
  /** The points the run raised on it. */
  points: texts,
  /** The `Docs: none` lines of its commits. */
  docsNone: texts,
});

/**
 * The data of a build report, an `assessment` record: the plan it built by path and accepted
 * digest, the whole gate passing on the final revision, the final review and what it required,
 * each seen at a commit, and what each leaf left. It checks shape alone.
 */
export const buildReport = type({
  '+': 'reject',
  schema: "'puni.assessment/1'",
  plan: { '+': 'reject', path: text, digest },
  gate: { '+': 'reject', revision: commit, passed: 'true' },
  review: {
    '+': 'reject',
    record: text,
    required: type({ '+': 'reject', what: text, seen: commit }).array(),
  },
  leaves: builtLeaf.array(),
});

/** A build report. */
export type BuildReport = Stored<typeof buildReport.infer>;

/** What a build report keeps of one leaf. */
export type BuiltLeaf = BuildReport['leaves'][number];
