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
 * Its final review is a record filed by its own `review` run, judged by `judgeFinalReview`. It
 * ignores undeclared keys, as when reports of this version were filed. Scores are percentages.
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

const fullCommit = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/** Capture the checked head and its required check results before merge or owner handoff.
 * The candidate earned the independent scores. The base bounds the checked change, which
 * publication compares with the first-parent change introduced by the forge merge. */
export const checkedPullRequestSchema = type({
  '+': 'reject',
  number: /^\d+(?:\.\d+)*$/u,
  pull: /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/u,
  branch: textSchemaText,
  base: fullCommit,
  checkedHead: fullCommit,
  candidate: fullCommit,
  checks: type({
    '+': 'reject',
    name: textSchemaText,
    outcome: "'pass'",
    'link?': textSchemaText,
    'state?': textSchemaText,
    'workflow?': textSchemaText,
  })
    .array()
    .atLeastLength(1),
});

/** Version 6 build handoffs carry one receipt per PR and
 * cite the final review's subject separately from each independently scored candidate. */
export const buildHandoffSchema = type({
  '+': 'reject',
  schema: "'puni.assessment/6'",
  ...reportOf(percentSchema),
  gate: { '+': 'reject', revision: fullCommit, passed: 'true' },
  review: { '+': 'reject', record: textSchemaText, revision: fullCommit, findings: texts },
  deliveries: checkedPullRequestSchema.merge({ merged: fullCommit }).array(),
  target: { '+': 'reject', repository: textSchemaText, branch: textSchemaText },
  authority: textSchemaText,
  decisions: texts,
  followUp: texts,
});

/** The exact-head evidence saved before an authorized merge or a checked owner handoff. */
export type PuniCheckedPullRequest = PuniDeepReadonly<typeof checkedPullRequestSchema.infer>;

/** Build assessment versions 3, 4 and 6. Historical reports retain only the evidence they filed. */
export type PuniBuildReport = PuniDeepReadonly<
  | typeof buildHandoffSchema.infer
  | typeof buildReportSchema.infer
  | typeof buildReportV3Schema.infer
>;

/** Recognizes historical assessments and version 6 build handoffs. */
export function isBuildReport(document: unknown): document is PuniBuildReport {
  return (
    buildHandoffSchema.allows(document) ||
    buildReportSchema.allows(document) ||
    buildReportV3Schema.allows(document)
  );
}

/** `report` with its scores as percentages: only historical shares need conversion, and handoff receipts pass through intact. */
export function buildReportInPercent(report: PuniBuildReport): PuniBuildReport {
  if (report.schema !== 'puni.assessment/3') return report;
  return {
    ...report,
    leaves: report.leaves.map((leaf) => ({ ...leaf, scores: leaf.scores.map(percentOfShare) })),
  };
}
