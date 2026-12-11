import { percentText, type PuniPercent } from '@puni-monorepo/shared-points';
import type { PuniFiledReviewRecord, PuniPlanForm2 } from '@puni-monorepo/shared-records';

type PuniBuiltPlan = Extract<PuniPlanForm2, { plan: unknown }>;
type PuniFinalReviewTemplate = NonNullable<PuniBuiltPlan['plan']['finalReview']>;

export const finalReviewBar: PuniPercent = 70;

export function finalReviewRun(
  document: PuniBuiltPlan,
  template: PuniFinalReviewTemplate,
  revision: string,
): string {
  const by = `${template.id}@${template.version}`;
  const { title } = document.plan.record;
  return [
    `In a checkout at ${revision}, run`,
    `puni workflow run review --state STATE --input template=${by} --input subject=${revision}`,
    `--input instruction="Review what the build of ${title} delivered."`,
    '--input journal=JOURNAL',
    `--input title="Final review of ${title}" --input topics=build,review`,
    `--input summary="The final review of the build of ${title}."`,
    'until it is done, then next',
  ].join(' ');
}

/** Takes a review with or without the bug-proofs line, so build reports completed before reviews proved bugs still pass the records check. */
export function judgeFinalReview(
  document: PuniBuiltPlan,
  revision: string,
  { commit, review }: PuniFiledReviewRecord,
): string | undefined {
  const wanted = document.plan.finalReview;
  if (wanted === undefined) return 'the plan names no template for its final review';
  const { template } = review;
  if (template?.id !== wanted.id || template.version !== wanted.version) {
    const by = template === undefined ? 'no template' : `${template.id}@${template.version}`;
    return `it reviews by ${by}, not by ${wanted.id}@${wanted.version}`;
  }
  if (review.run?.workflow !== 'review') return 'no review run filed it';
  if (review.snapshot !== undefined) return 'it reviews a working tree, not a commit';
  if (commit !== revision) return `it reviews ${commit ?? 'no commit'}, not ${revision}`;
  const blocking = review.findings.filter(({ impact }) => impact >= finalReviewBar);
  if (blocking.length > 0) {
    const named = blocking.map(
      ({ id, title, impact }) => `${id} ${title} (${percentText(impact)})`,
    );
    return `it holds findings at impact ${percentText(finalReviewBar)} or more: ${named.join('; ')}`;
  }
  return undefined;
}

/** How an active build judges its final review: {@link judgeFinalReview}, once the review carries the bug-proofs line, as one whose bugs ran does. */
export function judgeProvingFinalReview(
  document: PuniBuiltPlan,
  revision: string,
  filed: PuniFiledReviewRecord,
): string | undefined {
  const wanted = document.plan.finalReview;
  if (wanted === undefined || filed.review.bugProofs !== undefined) {
    return judgeFinalReview(document, revision, filed);
  }
  return `it is not a proving review: it carries no bug-proofs line, so no bug it claims was run. ${finalReviewRun(document, wanted, revision)}`;
}
