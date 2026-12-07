import { type } from 'arktype';
import { shareSchemaText } from '@puni-monorepo/shared-points';
import {
  commitSchema,
  digestSchema,
  type PuniDeepReadonly,
  runLinkSchema,
  textSchemaText,
} from './document-parts';

const texts = type(textSchemaText).array();

/** What one leaf of a build left: its commits or its cited result, and how it was taken. */
const builtLeaf = type({
  '+': 'reject',
  number: textSchemaText,
  /** The commits that delivered a leaf that changes the repository. */
  'commits?': type(commitSchema).array().atLeastLength(1),
  /** The result a `record` or `operation` leaf cites. */
  'cited?': textSchemaText,
  /** The tests it named, each seen failing without the change and passing with it. */
  tests: texts,
  /** The documentation homes it named, each seen changed. */
  docs: texts,
  /** The scores another agent gave it, the fresh review's last. */
  scores: type(shareSchemaText).array(),
  /** The points the run raised on it. */
  points: texts,
  /** The `Docs: none` lines of its commits. */
  docsNone: texts,
});

/**
 * Its final review is a record filed by a `review` run of its own, judged by `judgeFinalReview`.
 * It ignores a key it does not declare, as it did when reports of this version were filed.
 */
export const buildReportSchema = type({
  schema: "'puni.assessment/3'",
  plan: { '+': 'reject', path: textSchemaText, digest: digestSchema },
  gate: { '+': 'reject', revision: commitSchema, passed: 'true' },
  review: { '+': 'reject', record: textSchemaText },
  leaves: builtLeaf.array(),
  run: runLinkSchema,
});

export type PuniBuildReport = PuniDeepReadonly<typeof buildReportSchema.infer>;

/** What a build report keeps of one leaf. */
export type PuniBuiltLeaf = PuniBuildReport['leaves'][number];
