import { type } from 'arktype';
import { shareSchemaText } from '@puni-monorepo/shared-points';
import {
  commitSchema,
  digestSchema,
  type PuniDeepReadonly,
  runLinkSchema,
  textSchemaText,
} from './document-parts';
import { slugPattern } from './records-schema';

/** A finding's id in a review record. */
const findingIdSchema = type(slugPattern);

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
 * The data of a build report, an `assessment` record, version 1: the plan it built by path and
 * accepted digest, the whole gate passing on the final revision, the final review and what it
 * required, each seen at a commit, and what each leaf left. It checks shape alone.
 */
export const buildReportV1Schema = type({
  '+': 'reject',
  schema: "'puni.assessment/1'",
  plan: { '+': 'reject', path: textSchemaText, digest: digestSchema },
  gate: { '+': 'reject', revision: commitSchema, passed: 'true' },
  review: {
    '+': 'reject',
    record: textSchemaText,
    required: type({ '+': 'reject', what: textSchemaText, seen: commitSchema }).array(),
  },
  leaves: builtLeaf.array(),
});

/**
 * The data of a build report, version 2: one of version 1 that names the `build` run that filed it,
 * as {@link runLinkSchema} does.
 */
export const buildReportV2Schema = buildReportV1Schema.merge({
  schema: "'puni.assessment/2'",
  run: runLinkSchema,
});

/**
 * The data of a build report, version 3: one of version 2 whose final review is a review record,
 * so each finding it required is named by its id in that record, with the commit it is seen at,
 * rather than by a copy of its text.
 */
export const buildReportV3Schema = buildReportV2Schema.merge({
  schema: "'puni.assessment/3'",
  review: {
    '+': 'reject',
    record: textSchemaText,
    required: type({ '+': 'reject', finding: findingIdSchema, seen: commitSchema }).array(),
  },
});

/** A build report of any data version. */
export const buildReportSchema = buildReportV1Schema
  .or(buildReportV2Schema)
  .or(buildReportV3Schema);

/** The names a build report gives in its `schema` field: one per data version it is filed under. */
export const buildReportSchemaNames = [
  'puni.assessment/1',
  'puni.assessment/2',
  'puni.assessment/3',
] as const;

/** A build report of any data version; versions 2 and 3 name their run, version 3 names the final review's findings by id. */
export type PuniBuildReport = PuniDeepReadonly<typeof buildReportSchema.infer>;

/** What a build report keeps of one leaf. */
export type PuniBuiltLeaf = PuniBuildReport['leaves'][number];
