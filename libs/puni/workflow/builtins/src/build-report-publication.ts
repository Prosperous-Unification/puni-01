import { posix, resolve } from 'node:path';
import {
  type PuniCheckoutFiles,
  type PuniRepositoryPairsRequirements,
  recordNameOf,
  recordPlaceOf,
  statusDirectory,
} from '@puni-monorepo/shared-checkout';
import * as plans from '@puni-monorepo/shared-plan';
import * as assessment from '@puni-monorepo/shared-records';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { describeCause } from '@puni-monorepo/shared-failures';
import { blockTask, canonicalJson } from '@puni-monorepo/shared-workflow';
import {
  recordsRepository,
  publicationValue,
  type PuniRecordsOriginGit,
} from './record-publication';
import type { PuniBuildHostRequirements } from './build-host';
import { PuniBuildStepFailed } from './failures';

/** Reads the versioned payload of a plan or assessment in the given records checkout. */
export const buildRecordDataOf = (
  files: PuniCheckoutFiles,
  path: string,
  kind: 'plan' | 'assessment',
): unknown => {
  const body = assessment.readRecordBody(files.readText(path));
  if (body === undefined) return undefined;
  const held = assessment.readRecordData(kind, body, assessment.recordDataSchemas);
  return held.kind === 'document' ? held.document : undefined;
};

/** Records operations for checking the remote report and publishing its original completion commit. */
export type PuniBuildRecordsGit = PuniRecordsOriginGit &
  Pick<PuniRepositoryPairsRequirements['git'], 'fastForward' | 'listCommitPaths' | 'pushCommit'>;

/** The filed report ties the proving review to the gate and enriches source plans with their journaled receipts. */
export function buildReportOf(
  document: Extract<assessment.PuniPlanForm2, { plan: unknown }>,
  path: string,
  env: PuniServiceCallEnv,
  state: {
    taken?: readonly plans.PuniTakenLeaf[] | undefined;
    revision?: string | undefined;
    reviewed?: { record: string; revision: string; findings?: readonly string[] } | undefined;
    deliveries?: Extract<Report, { schema: 'puni.assessment/6' }>['deliveries'] | undefined;
  },
): Report {
  const { reviewed, revision } = state;
  if (!revision || !reviewed)
    return refuseEvidence('the final gate or proving review left no revision to report');
  const evidence = {
    run: assessment.runLinkOf(env),
    plan: { path, digest: plans.buildDigest(document) },
    gate: { revision, passed: true as const },
    review: { record: reviewed.record },
    leaves: (state.taken ?? []).map(({ commits, cited, ...evidence }) => ({
      ...evidence,
      ...(commits && { commits }),
      ...(cited !== undefined && { cited }),
    })),
  };
  const authority = plans.mergeAuthorityOf(document);
  if ('problem' in authority) return refuseEvidence(authority.problem);
  const report: Report =
    document.schema === 'puni.plan/9'
      ? {
          ...evidence,
          schema: 'puni.assessment/6',
          target: document.deliveryTarget,
          authority: authority.source,
          ...assessment.handoffReferences(document),
          deliveries: state.deliveries ?? [],
          review: {
            record: evidence.review.record,
            revision: reviewed.revision,
            findings: reviewed.findings ?? [],
          },
        }
      : { ...evidence, schema: 'puni.assessment/4' };
  const problem = plans.judgeBuildReport(document, path, report);
  if (problem !== undefined) return refuseEvidence(`the build report is incomplete: ${problem}`);
  return report;
}

function refuseEvidence(reason: string): never {
  throw new PuniBuildStepFailed({ details: { reason } });
}

function deliveryEvidence(report: Report) {
  if (report.schema === 'puni.assessment/6') return canonicalJson(report);
  const { run, plan, gate, review, leaves } = report;
  return canonicalJson({ run: run.id, digest: plan.digest, gate, review, leaves });
}

function checkSavedEvidence(actual: Report, expected?: Report) {
  if (expected && deliveryEvidence(actual) !== deliveryEvidence(expected))
    return refuseEvidence('the filed assessment contradicts the saved delivery evidence');
}

type Report = assessment.PuniBuildReport;

type PublicationHost = Pick<
  PuniBuildHostRequirements,
  'git' | 'recordsGit' | 'checkoutFiles' | 'remoteRecords' | 'recordsCatalog'
>;

/** Locates the completion commit and compares the entire versioned handoff on recovery and remote reuse. */
export function buildReportPublication(host: PublicationHost) {
  const { git, recordsGit, checkoutFiles, remoteRecords, recordsCatalog } = host;
  const completedReport = (
    files: PuniCheckoutFiles,
    planPath: string,
    digest: string,
    reviewProblem: typeof plans.judgeFinalReview,
  ) => {
    const plan = recordsCatalog.locate(files, planPath);
    if (plan?.kind !== 'plan' || recordPlaceOf(plan.path)?.status !== '040-completed')
      return undefined;
    const judged = assessment.judgePlanForm2(buildRecordDataOf(files, plan.path, 'plan'));
    if ('problem' in judged || judged.document.outcome !== 'accepted') return undefined;
    let invalidReview: string | undefined;
    const records = recordsCatalog.list(files);
    for (const { kind, path } of records) {
      if (kind !== 'assessment') continue;
      const report = buildRecordDataOf(files, path, 'assessment');
      if (!assessment.isBuildReport(report) || report.plan.digest !== digest) continue;
      if (recordNameOf(report.plan.path) !== plan.name) continue;
      const problemWithReport = plans.judgeBuildReport(judged.document, plan.path, report);
      if (problemWithReport) {
        if (report.schema === 'puni.assessment/6')
          return refuseEvidence(`${path}: ${problemWithReport}`);
        continue;
      }
      let review: ReturnType<typeof assessment.finalReviewCitedAs>;
      try {
        review = assessment.finalReviewCitedAs(records, report.review.record);
      } catch (cause) {
        if (!(cause instanceof assessment.PuniFinalReviewAmbiguous)) throw cause;
        invalidReview ??= `${path}: ${cause.message}`;
        continue;
      }
      if (review === undefined) continue;
      const filedReview = assessment.readFiledReview(files.readText(review.path));
      if (
        report.schema === 'puni.assessment/6' &&
        canonicalJson(assessment.reviewFollowUp(filedReview)) !==
          canonicalJson(report.review.findings)
      )
        return refuseEvidence(`the follow-up contradicts ${review.path}`);
      const judgeReview =
        report.schema === 'puni.assessment/6' ? plans.judgeProvingFinalReview : reviewProblem;
      const problem = judgeReview(judged.document, report.gate.revision, filedReview);
      if (problem === undefined) {
        const handoff = assessment.ownerHandoff(report);
        const answer = report.schema === 'puni.assessment/6' ? { filed: path, handoff } : path;
        return { path, plan: plan.path, review: review.path, document: report, answer };
      }
      invalidReview ??= `${review.path}: ${problem}`;
    }
    if (invalidReview !== undefined) return refuseEvidence(invalidReview);
    return undefined;
  };
  const reviewIsPublished = (root: string, review: string) =>
    remoteRecords.read(
      root,
      (files) => assessment.finalReviewCitedAs(recordsCatalog.list(files), review) !== undefined,
    );
  const publishedReport = (root: string, path: string, digest: string, expected?: Report) =>
    remoteRecords.read(root, (files) => {
      const found = completedReport(files, path, digest, plans.judgeFinalReview);
      if (found) checkSavedEvidence(found.document, expected);
      return found;
    });
  const savedReport = (root: string, plan: string, digest: string) =>
    git.readRecordAddition(root, plan, (checkout, commit) => {
      const files = checkoutFiles.open(checkout, 'system-records');
      const held = completedReport(files, plan, digest, plans.judgeProvingFinalReview);
      if (held?.plan !== plan) return undefined;
      return {
        ...held,
        commit,
        contents: { [held.path]: files.readText(held.path), [plan]: files.readText(plan) },
      };
    });
  const publishSavedReport = async (root: string, plan: string, digest: string, retry?: Report) => {
    const previous = posix.join(statusDirectory('plan', '030-in-progress'), posix.basename(plan));
    let saved = await savedReport(root, plan, digest);
    if (saved === undefined && retry !== undefined) {
      // The checkout can contain our completed plan and report after Git refused their commit.
      const files = checkoutFiles.open(root, 'system-records');
      const pending = completedReport(files, plan, digest, plans.judgeProvingFinalReview);
      if (
        pending?.plan === plan &&
        deliveryEvidence(pending.document) === deliveryEvidence(retry)
      ) {
        await git.commit(
          root,
          [
            pending.path,
            previous,
            plan,
            ...(reviewIsPublished(root, pending.review) ? [] : [pending.review]),
          ],
          `File ${pending.path}, and complete ${plan}`,
          { run: retry.run.id },
        );
        saved = await savedReport(root, plan, digest);
      }
    }
    if (saved === undefined) {
      return refuseEvidence(`no committed build report completes ${plan} for digest ${digest}`);
    }
    checkSavedEvidence(saved.document, retry);
    const repository = recordsRepository({ git: recordsGit }, root);
    const { parents, paths } = publicationValue(recordsGit.listCommitPaths(root, saved.commit));
    const [base] = parents;
    const required = [previous, plan, saved.path];
    const unexpected = paths.find((path) => !required.includes(path) && path !== saved.review);
    if (unexpected !== undefined) {
      return refuseEvidence(`the build report commit also changes ${unexpected}`);
    }
    const missing = required.find((path) => !paths.includes(path));
    if (missing !== undefined || base === undefined || parents.length !== 1) {
      return refuseEvidence(
        `${saved.commit} must file ${saved.path} and move ${previous} to ${plan} in a single-parent commit`,
      );
    }
    const pushed = publicationValue(
      recordsGit.pushCommit(root, { ...repository, base, commit: saved.commit }),
    );
    if ('moved' in pushed) {
      return refuseEvidence(
        `the records branch ${repository.branch} moved from ${base} before ${saved.commit} could be published`,
      );
    }
    const published = remoteRecords.read(root, (remote) => {
      const held = completedReport(remote, plan, digest, plans.judgeProvingFinalReview);
      return held?.path === saved.path &&
        held.plan === plan &&
        Object.entries(saved.contents).every(([file, text]) => remote.readText(file) === text)
        ? held.answer
        : undefined;
    });
    if (!published) {
      return refuseEvidence(`the records default branch does not hold ${saved.path} and ${plan}`);
    }
    return published;
  };
  const forwardRecords = (root: string, current: string) => {
    const tip = publicationValue(recordsGit.fetchDefaultBranch(root, 'origin'));
    if (current !== tip.commit)
      publicationValue(recordsGit.fastForward(root, tip.branch, tip.commit));
  };
  async function fileReport(
    path: string,
    report: Report,
    env: PuniServiceCallEnv,
    checkout: { root: string; rules: number; files: PuniCheckoutFiles },
  ) {
    const { root, rules } = checkout;
    let { files } = checkout;
    const published = publishedReport(root, path, report.plan.digest, report);
    if (published !== undefined) return published.answer;
    if (recordPlaceOf(path)?.status === '040-completed') {
      return publishSavedReport(root, path, report.plan.digest, report);
    }
    const reviewPublished = reviewIsPublished(root, report.review.record);
    if (reviewPublished) {
      const originalPlan = files.readText(path);
      forwardRecords(root, files.readHeadCommit());
      files = checkoutFiles.open(root, 'system-records');
      const reused = publishedReport(root, path, report.plan.digest, report);
      if (reused !== undefined) return reused.answer;
      if (files.readText(path) !== originalPlan)
        return refuseEvidence(`the plan at ${path} changed while updating the records checkout`);
    }
    const title = `Build of ${recordPlaceOf(path)?.name.split('/').at(-1)?.replace(/\.md$/u, '') ?? path}`;
    // A report whose name another record holds is named by its plan's digest, the same in every
    // attempt; a repeated completion found its own report by digest above, so it never gets here.
    const existing =
      report.schema === 'puni.assessment/6'
        ? recordsCatalog.list(files).find((file) => {
            if (file.kind !== 'assessment') return false;
            const held = buildRecordDataOf(files, file.path, 'assessment');
            if (
              !assessment.isBuildReport(held) ||
              held.plan.digest !== report.plan.digest ||
              held.run.id !== report.run.id
            )
              return false;
            checkSavedEvidence(held, report);
            return true;
          })
        : undefined;
    const record =
      existing?.path ??
      recordsCatalog.file(files, {
        kind: 'assessment',
        title,
        suffix: { digest: report.plan.digest },
        topics: 'build',
        summary: 'What the build of the plan delivered, and the evidence that it passed.',
        commit: report.gate.revision,
        rules,
        body: `# ${title}\n\n${assessment.ownerHandoff(report)}\n\n\`\`\`json puni-data\n${JSON.stringify(report, null, 2)}\n\`\`\`\n`,
        author: assessment.authorOf(env),
      });
    const moved = recordsCatalog.changeStatus(files, {
      record: path,
      status: '040-completed',
      author: assessment.authorOf(env),
    });
    // The final review a review run filed is committed with the report that names it, if it is not yet.
    await git.commit(
      root,
      [record, moved.from, moved.path, ...(reviewPublished ? [] : [report.review.record])],
      `File ${record}, and complete ${moved.path}`,
      { run: report.run.id },
    );
    return publishSavedReport(root, moved.path, report.plan.digest, report);
  }
  async function complete(
    path: string,
    report: Report,
    env: PuniServiceCallEnv,
    journal: string | undefined,
    checkout: Parameters<typeof fileReport>[3],
    checkRemote: (target: { repository: string; branch: string }) => void,
    evidence?: { readonly origin: 'completion-commit' },
  ) {
    const { files } = checkout;
    if (report.schema !== 'puni.assessment/6') return fileReport(path, report, env, checkout);

    const read = assessment.judgePlanForm2(buildRecordDataOf(files, path, 'plan'));
    if (
      'problem' in read ||
      read.document.schema !== 'puni.plan/9' ||
      read.document.outcome !== 'accepted' ||
      !journal
    )
      return refuseEvidence('the pending PR handoff needs its accepted source plan and journal');
    const problem = plans.judgeBuildReport(read.document, path, report);
    if (problem) return refuseEvidence(problem);
    const directory = resolve(env.workspace.root, journal);
    const receipts = assessment.handoffJournal(git, directory, report.plan.digest);
    const source = env.workspace.root;
    const { deliveryTarget: target } = read.document;
    receipts.savePendingPublication(report, evidence);
    checkRemote(target);
    const tip = await git.fetchTip(source, target.branch);
    for (const { merged, ...checked } of report.deliveries) {
      const end = await git.pullRequestEnd(source, checked.branch, {
        ...checked,
        baseBranch: target.branch,
      });
      if (!end || !('merged' in end) || end.merged !== merged)
        return refuseEvidence(
          `the landed revision of ${checked.pull} contradicts the saved handoff`,
        );
      await git.checkLandedRevision(source, { ...checked, merged }, report.gate.revision, tip);
    }
    const published = await fileReport(path, report, env, checkout).catch((cause: unknown) =>
      blockTask(`publication pending for ${report.plan.path}: ${describeCause(cause)}`),
    );
    receipts.markPublished(report);
    return published;
  }

  async function resumePublication(
    root: string,
    path: string,
    digest: string,
    env: PuniServiceCallEnv,
    journal: string | undefined,
    publish: (
      report: Report,
      evidence?: { origin: 'completion-commit' },
    ) => ReturnType<typeof complete>,
  ) {
    const receipts =
      journal &&
      assessment.handoffJournal(git, resolve(env.workspace.root, journal), digest).publication();
    if (receipts) {
      if (receipts.status === 'published') {
        const remote = publishedReport(root, path, digest, receipts.report);
        if (remote) return remote.answer;
      }
      return publish(receipts.report);
    }
    const isCompleted = recordPlaceOf(path)?.status === '040-completed';
    const saved = journal && isCompleted ? await savedReport(root, path, digest) : undefined;
    const remote = publishedReport(root, path, digest, saved?.document);
    if (remote) return remote.answer;
    if (saved?.document.schema === 'puni.assessment/6')
      return publish(saved.document, { origin: 'completion-commit' });
    return isCompleted ? publishSavedReport(root, path, digest) : undefined;
  }
  return {
    complete,
    resumePublication,
    publishedReport,
    publishSavedReport,
    reviewIsPublished,
    forwardRecords,
  };
}
