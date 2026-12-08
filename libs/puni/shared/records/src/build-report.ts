import { type, type Type } from 'arktype';
import { percentOfShare, percentSchema } from '@puni-monorepo/shared-points';
import {
  commitSchema,
  digestSchema,
  type PuniDeepReadonly,
  runLinkSchema,
  textSchemaText,
} from './document-parts';

const texts = type(textSchemaText).array();

/** What one leaf of a build left: its commits or its cited result, and how it was taken. */
const builtLeafOf = (score: Type<number>) =>
  type({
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
    scores: score.array(),
    /** The points the run raised on it. */
    points: texts,
    /** The `Docs: none` lines of its commits. */
    docsNone: texts,
  });

const reportOf = (score: Type<number>) =>
  ({
    plan: { '+': 'reject', path: textSchemaText, digest: digestSchema },
    gate: { '+': 'reject', revision: commitSchema, passed: 'true' },
    review: { '+': 'reject', record: textSchemaText },
    leaves: builtLeafOf(score).array(),
    run: runLinkSchema,
  }) as const;

/**
 * Its final review is a record filed by a `review` run of its own, judged by `judgeFinalReview`.
 * It ignores a key it does not declare, as it did when reports of this version were filed. Its
 * scores are percentages.
 */
export const buildReportSchema = type({
  schema: "'puni.assessment/4'",
  ...reportOf(percentSchema),
});

/** `puni.assessment/3`, as build reports were filed before their scores were percentages. */
export const buildReportV3Schema = type({
  schema: "'puni.assessment/3'",
  ...reportOf(type('0 <= number <= 1')),
});

/** A build report of either version; {@link buildReportInPercent} gives its scores as percentages. */
export type PuniBuildReport = PuniDeepReadonly<
  typeof buildReportSchema.infer | typeof buildReportV3Schema.infer
>;

export function isBuildReport(document: unknown): document is PuniBuildReport {
  return buildReportSchema.allows(document) || buildReportV3Schema.allows(document);
}

/** `report` with its scores as percentages: a `puni.assessment/3` share keeps its precision. */
export function buildReportInPercent(report: PuniBuildReport): PuniBuildReport {
  if (report.schema !== 'puni.assessment/3') return report;
  return {
    ...report,
    leaves: report.leaves.map((leaf) => ({ ...leaf, scores: leaf.scores.map(percentOfShare) })),
  };
}

/** What a build report keeps of one leaf. */
export type PuniBuiltLeaf = PuniBuildReport['leaves'][number];
