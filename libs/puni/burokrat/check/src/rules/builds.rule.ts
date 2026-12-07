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

export const buildReportEpoch = 9;

function documentOf({ path, kind }: PuniRecordFile, { files }: PuniRuleReading): unknown {
  const body = readRecordBody(files.readText(path));
  if (body === undefined) return undefined;
  const held = readRecordData(kind, body, recordDataSchemas);
  return held.kind === 'document' ? held.document : undefined;
}

const isBuiltPlan = (document: unknown): document is Extract<PuniPlanForm2, { plan: unknown }> =>
  typeof document === 'object' &&
  document !== null &&
  isPlanForm2Schema(Reflect.get(document, 'schema')) &&
  Reflect.get(document, 'outcome') === 'accepted';

const isBuildReport = (document: unknown): document is PuniBuildReport =>
  typeof document === 'object' &&
  document !== null &&
  buildReportSchemaNames.some((name) => name === Reflect.get(document, 'schema'));

/** Only reports of version 3: older ones ran their final review inside the build. */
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
