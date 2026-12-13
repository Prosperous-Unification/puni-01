import { posix } from 'node:path';
import {
  type PuniCheckoutFiles,
  recordNameOf,
  recordPlaceOf,
  statusDirectory,
} from '@puni-monorepo/shared-checkout';
import {
  judgeBuildReport,
  judgeFinalReview,
  judgeProvingFinalReview,
} from '@puni-monorepo/shared-plan';
import {
  isBuildReport,
  readFiledReview,
  judgePlanForm2,
  readRecordBody,
  readRecordData,
  recordDataSchemas,
} from '@puni-monorepo/shared-records';
import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import {
  recordsRepository,
  publicationValue,
  type PuniRecordsOriginGit,
} from './record-publication';
import type { PuniBuildHostRequirements } from './build-host';
import { PuniBuildStepFailed } from './failures';

export const buildRecordDataOf = (
  files: PuniCheckoutFiles,
  path: string,
  kind: 'plan' | 'assessment',
): unknown => {
  const body = readRecordBody(files.readText(path));
  const held = body === undefined ? undefined : readRecordData(kind, body, recordDataSchemas);
  return held?.kind === 'document' ? held.document : undefined;
};

export type PuniBuildRecordsGit = PuniRecordsOriginGit & {
  listCommitPaths(
    root: string,
    commit: string,
  ): PuniOrFailure<{ readonly parents: readonly string[]; readonly paths: readonly string[] }>;
  pushCommit(
    root: string,
    push: {
      readonly remote: string;
      readonly branch: string;
      readonly base: string;
      readonly commit: string;
    },
  ): PuniOrFailure<{ readonly pushed: true } | { readonly moved: true }>;
};

/** Locate the original completion commit even if HEAD moved. Only that commit can be retried against its parent. */
export function buildReportPublication({
  git,
  recordsGit,
  checkoutFiles,
  remoteRecords,
  recordsCatalog,
}: Pick<
  PuniBuildHostRequirements,
  'git' | 'recordsGit' | 'checkoutFiles' | 'remoteRecords' | 'recordsCatalog'
>) {
  const completedReport = (
    files: PuniCheckoutFiles,
    planPath: string,
    digest: string,
    reviewProblem: typeof judgeFinalReview,
  ) => {
    const plan = recordsCatalog.locate(files, planPath);
    if (plan?.kind !== 'plan' || recordPlaceOf(plan.path)?.status !== '040-completed')
      return undefined;
    const judged = judgePlanForm2(buildRecordDataOf(files, plan.path, 'plan'));
    if ('problem' in judged || judged.document.outcome !== 'accepted') return undefined;
    for (const { kind, path } of recordsCatalog.list(files)) {
      if (kind !== 'assessment') continue;
      const report = buildRecordDataOf(files, path, 'assessment');
      if (!isBuildReport(report) || report.plan.digest !== digest) continue;
      if (recordNameOf(report.plan.path) !== plan.name) continue;
      const review = recordsCatalog.locate(files, report.review.record);
      if (review?.kind !== 'assessment-review') continue;
      if (judgeBuildReport(judged.document, plan.path, report) !== undefined) continue;
      const filedReview = readFiledReview(files.readText(review.path));
      const problem = reviewProblem(judged.document, report.gate.revision, filedReview);
      if (problem !== undefined) {
        throw new PuniBuildStepFailed({ details: { reason: `${review.path}: ${problem}` } });
      }
      return { path, plan: plan.path, review: review.path };
    }
    return undefined;
  };
  const publishedReport = (root: string, path: string, digest: string) =>
    remoteRecords.read(root, (files) => completedReport(files, path, digest, judgeFinalReview));
  const publishSavedReport = async (root: string, plan: string, digest: string) => {
    const saved = await git.readRecordAddition(root, plan, (checkout, commit) => {
      const files = checkoutFiles.open(checkout, 'system-records');
      const held = completedReport(files, plan, digest, judgeProvingFinalReview);
      if (held?.plan !== plan) return undefined;
      return {
        ...held,
        commit,
        contents: { [held.path]: files.readText(held.path), [plan]: files.readText(plan) },
      };
    });
    if (saved === undefined) {
      throw new PuniBuildStepFailed({
        details: { reason: `no committed build report completes ${plan} for digest ${digest}` },
      });
    }
    const repository = recordsRepository({ git: recordsGit }, root);
    const { parents, paths } = publicationValue(recordsGit.listCommitPaths(root, saved.commit));
    const [base] = parents;
    const previous = posix.join(statusDirectory('plan', '030-in-progress'), posix.basename(plan));
    const required = [previous, plan, saved.path];
    const unexpected = paths.find((path) => !required.includes(path) && path !== saved.review);
    if (unexpected !== undefined) {
      throw new PuniBuildStepFailed({
        details: { reason: `the build report commit also changes ${unexpected}` },
      });
    }
    const missing = required.find((path) => !paths.includes(path));
    if (missing !== undefined || base === undefined || parents.length !== 1) {
      throw new PuniBuildStepFailed({
        details: {
          reason: `${saved.commit} must file ${saved.path} and move ${previous} to ${plan} in a single-parent commit`,
        },
      });
    }
    const pushed = publicationValue(
      recordsGit.pushCommit(root, { ...repository, base, commit: saved.commit }),
    );
    if ('moved' in pushed) {
      throw new PuniBuildStepFailed({
        details: {
          reason: `the records branch ${repository.branch} moved from ${base} before ${saved.commit} could be published`,
        },
      });
    }
    const isPublished = remoteRecords.read(root, (remote) => {
      const held = completedReport(remote, plan, digest, judgeProvingFinalReview);
      return (
        held?.path === saved.path &&
        held.plan === plan &&
        Object.entries(saved.contents).every(([file, text]) => remote.readText(file) === text)
      );
    });
    if (!isPublished) {
      throw new PuniBuildStepFailed({
        details: { reason: `the records default branch does not hold ${saved.path} and ${plan}` },
      });
    }
    return saved.path;
  };
  return { publishedReport, publishSavedReport };
}
