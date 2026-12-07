import type { PuniFiledReviewRecord, PuniPlanForm2 } from '@puni-monorepo/shared-records';

/** The impact from which a finding of the final review blocks the build until it is fixed and the new revision reviewed. */
export const finalReviewBar = 7;

/**
 * Why `filed` is not the final review the plan `document` needs of `revision`; nothing when it
 * is. The final review is a review record filed by a `review` run of its own, by the template the
 * plan names, of `revision` as a commit rather than a working tree, holding no finding at
 * {@link finalReviewBar} or more.
 */
export function judgeFinalReview(
  document: Extract<PuniPlanForm2, { plan: unknown }>,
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
    const named = blocking.map(({ id, title, impact }) => `${id} ${title} (${String(impact)})`);
    return `it holds findings at impact ${String(finalReviewBar)} or more: ${named.join('; ')}`;
  }
  return undefined;
}
