import { buildDigest, judgeBuildReport, judgeFinalReview } from '@puni-monorepo/shared-plan';
import {
  type PuniBuildReport,
  buildReportSchemaNames,
  type PuniPlanForm2,
  readRecordBody,
  readRecordData,
  recordDataSchemas,
  type PuniRecordFile,
  isPlanForm2Schema,
  type PuniFiledReviewRecord,
  readFiledReview,
} from '@puni-monorepo/shared-records';
import { posix } from 'node:path';
import type { PuniRuleBreach, PuniRepositoryRule, PuniRuleReading } from '../finding';

/** The rules epoch from which a completed plan of form 2 needs its build report. */
export const buildReportEpoch = 9;

/** The document a record's data block holds, or nothing when it holds none or an invalid one. */
function documentOf({ path, kind }: PuniRecordFile, { files }: PuniRuleReading): unknown {
  const body = readRecordBody(files.readText(path));
  if (body === undefined) return undefined;
  const held = readRecordData(kind, body, recordDataSchemas);
  return held.kind === 'document' ? held.document : undefined;
}

/** Whether `document` is an accepted plan of form 2. */
const isBuiltPlan = (document: unknown): document is Extract<PuniPlanForm2, { plan: unknown }> =>
  typeof document === 'object' &&
  document !== null &&
  isPlanForm2Schema(Reflect.get(document, 'schema')) &&
  Reflect.get(document, 'outcome') === 'accepted';

/** Whether `document` is a build report. */
const isBuildReport = (document: unknown): document is PuniBuildReport =>
  typeof document === 'object' &&
  document !== null &&
  buildReportSchemaNames.some((name) => name === Reflect.get(document, 'schema'));

/**
 * Why the final review a report of version 3 names is not the plan's, or nothing when it is: it
 * must be a review record here, whatever status directory it is in, that passes
 * `judgeFinalReview` for the gate's revision. Older reports ran their final review inside the build.
 */
function finalReviewProblem(
  plan: Extract<PuniPlanForm2, { plan: unknown }>,
  report: PuniBuildReport,
  records: readonly PuniRecordFile[],
  { files }: PuniRuleReading,
): string | undefined {
  if (report.schema !== 'puni.assessment/3') return undefined;
  const name = posix.basename(report.review.record);
  const file = records.find(
    ({ kind, path }) => kind === 'assessment-review' && posix.basename(path) === name,
  );
  if (file === undefined) return `its final review ${report.review.record} is no review record`;
  let filed: PuniFiledReviewRecord;
  try {
    filed = readFiledReview(files.readText(file.path));
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return `its final review ${file.path} does not read: ${error.message}`;
  }
  const problem = judgeFinalReview(plan, report.gate.revision, filed);
  return problem === undefined ? undefined : `its final review ${file.path}: ${problem}`;
}

/**
 * An accepted plan of form 2 in `040-completed`, whoever moved it there, has a build report: an assessment
 * naming the plan's digest that cites the whole gate passing on the final revision, the final
 * review with what it required seen, and for each leaf its commits or result, tests,
 * documentation, scores, points and any `Docs: none`, as `judgeBuildReport` says, and for a
 * report of version 3 a final review that passes, as `judgeFinalReview` says. Data that
 * does not read is the `records.data` rule's.
 */
export const requireBuildReports: PuniRepositoryRule = {
  id: 'records.build-report',
  since: buildReportEpoch,
  remedy:
    'finish the build with puni workflow run build, which files the report, or move the plan back to 030-in-progress',
  judge: (reading) => {
    const records = reading.records.list(reading.files);
    const reports = records
      .filter(({ kind }) => kind === 'assessment')
      .map((file) => documentOf(file, reading))
      .filter(isBuildReport);
    return records.flatMap((file): PuniRuleBreach[] => {
      if (file.kind !== 'plan' || !file.path.includes('/040-completed/')) return [];
      const plan = documentOf(file, reading);
      if (!isBuiltPlan(plan)) return [];
      const digest = buildDigest(plan);
      const named = reports.filter((report) => report.plan.digest === digest);
      if (named.length === 0) {
        return [
          {
            path: file.path,
            message: `is completed, but no build report names its digest ${digest}`,
          },
        ];
      }
      const problems = named.map(
        (report) =>
          judgeBuildReport(plan, file.path, report) ??
          finalReviewProblem(plan, report, records, reading),
      );
      if (problems.includes(undefined)) return [];
      return [
        {
          path: file.path,
          message: `is completed, but its build report does not cite the evidence: ${problems.join('; ')}`,
        },
      ];
    });
  },
};
