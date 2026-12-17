import {
  acceptedSuccessor,
  buildDigest,
  isBuiltPlan,
  judgeBuildReport,
  judgeFinalReview,
  type PuniFiledPlan,
  reportsClaimingPlan,
} from '@puni-monorepo/shared-plan';
import {
  type PuniBuildReport,
  isBuildReport,
  type PuniPlanForm2,
  readRecordBody,
  readRecordData,
  recordDataSchemas,
  type PuniRecordFile,
  type PuniFiledReviewRecord,
  readFiledReview,
  finalReviewCitedAs,
  PuniFinalReviewAmbiguous,
} from '@puni-monorepo/shared-records';
import type { PuniRuleBreach, PuniRepositoryRule, PuniRuleReading } from '../finding';
import { describeCause } from '@puni-monorepo/shared-failures';

export const buildReportRulesVersion = 9;

function documentOf({ path, kind }: PuniRecordFile, { files }: PuniRuleReading): unknown {
  const body = readRecordBody(files.readText(path));
  if (body === undefined) return undefined;
  const held = readRecordData(kind, body, recordDataSchemas);
  return held.kind === 'document' ? held.document : undefined;
}

function finalReviewProblem(
  plan: Extract<PuniPlanForm2, { plan: unknown }>,
  report: PuniBuildReport,
  records: readonly PuniRecordFile[],
  { files }: PuniRuleReading,
): string | undefined {
  let file: PuniRecordFile | undefined;
  try {
    file = finalReviewCitedAs(records, report.review.record);
  } catch (error) {
    if (error instanceof PuniFinalReviewAmbiguous) return describeCause(error);
    throw error;
  }
  if (file === undefined) return `its final review ${report.review.record} is no review record`;
  let filed: PuniFiledReviewRecord;
  try {
    filed = readFiledReview(files.readText(file.path));
  } catch (error) {
    return `its final review ${file.path} does not read: ${describeCause(error)}`;
  }
  const problem = judgeFinalReview(plan, report.gate.revision, filed);
  return problem === undefined ? undefined : `its final review ${file.path}: ${problem}`;
}

/**
 * An accepted plan of form 2 in `040-completed` needs one build report of its digest that cites the
 * evidence; one such report satisfies it beside a damaged one. A plan that an accepted plan
 * superseded, by `acceptedSuccessor`, needs none, unless a report claims it by
 * `reportsClaimingPlan`: a damaged report of its own keeps it a finding.
 */
export const requireBuildReports: PuniRepositoryRule = {
  id: 'records.build-report',
  since: buildReportRulesVersion,
  remedy:
    'finish the build with puni workflow run build, which files the report, or move the plan back to 030-in-progress; a plan an accepted plan superseded, each naming the other, needs no report',
  judge: (reading) => {
    const records = reading.records.list(reading.files);
    const documents = new Map<string, unknown>();
    const readData = (file: PuniRecordFile): unknown => {
      if (!documents.has(file.path)) documents.set(file.path, documentOf(file, reading));
      return documents.get(file.path);
    };
    const reports = records
      .filter(({ kind }) => kind === 'assessment')
      .map(readData)
      .filter(isBuildReport);
    const plans: readonly PuniFiledPlan[] = records
      .filter(({ kind }) => kind === 'plan')
      .map((file) => ({
        path: file.path,
        frontMatter: reading.records.readFrontMatter(reading.files, file.path),
        document: readData(file),
      }));
    return plans.flatMap((filed): PuniRuleBreach[] => {
      const { path, document: plan } = filed;
      if (!path.includes('/040-completed/') || !isBuiltPlan(plan)) return [];
      if (
        acceptedSuccessor(plans, filed) !== undefined &&
        reportsClaimingPlan(records, readData, plans, filed).length === 0
      ) {
        return [];
      }
      const digest = buildDigest(plan);
      const named = reports.filter((report) => report.plan.digest === digest);
      if (named.length === 0) {
        return [{ path, message: `is completed, but no build report names its digest ${digest}` }];
      }
      const problems = named.map(
        (report) =>
          judgeBuildReport(plan, path, report) ??
          finalReviewProblem(plan, report, records, reading),
      );
      if (problems.includes(undefined)) return [];
      return [
        {
          path,
          message: `is completed, but its build report does not cite the evidence: ${problems.join('; ')}`,
        },
      ];
    });
  },
};
