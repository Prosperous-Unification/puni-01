import {
  compareProofStanding,
  percentText,
  type PuniBugProofCounts,
  type PuniWorkflowPoint,
  roundedPercent,
} from '@puni-monorepo/shared-points';
import { PuniReviewRecordInvalid } from './failures';
import type { PuniReviewProofContext, PuniReviewRecord } from './review-record';

// The checks parseReviewRecord in review-record.ts, and the review Markdown in review-markdown.ts,
// make of a proving review, one that carries the bug-proofs line; parseReviewRecord, renderBody and
// readFiledReview keep their documentation.

type PuniProofPoint = Pick<PuniWorkflowPoint, 'id' | 'proof'>;

function refuse(reason: string): never {
  throw new PuniReviewRecordInvalid({ details: { reason } });
}

// Each count, then the unproven share of the points that carry a proof, 0% when none does.
export function bugProofsText({ proven, refuted, unproven }: PuniBugProofCounts): string {
  const proved = proven + refuted + unproven;
  const share = proved === 0 ? 0 : roundedPercent(unproven / proved);
  return `${String(proven)} proven, ${String(refuted)} refuted, ${String(unproven)} unproven (${percentText(share)})`;
}

export function requireImpactOrder(findings: readonly { readonly impact: number }[]): void {
  for (const [at, { impact }] of findings.entries()) {
    if (impact > (findings[at - 1]?.impact ?? Number.POSITIVE_INFINITY)) {
      refuse('findings must be ordered by descending impact');
    }
  }
}

export function requireStandingOrder(
  findings: readonly { readonly id: string; readonly impact: number }[],
  points: readonly PuniProofPoint[],
): void {
  const pointOf = (id: string) => points.find((point) => point.id === id) ?? {};
  for (const [at, finding] of findings.entries()) {
    const before = findings[at - 1];
    if (before === undefined) continue;
    const order = compareProofStanding(pointOf(before.id), pointOf(finding.id));
    if (order > 0 || (order === 0 && finding.impact > before.impact)) {
      refuse(
        `findings must be ordered by proof standing, then descending impact, as a record with the Bug proofs line is, which ${finding.id} after ${before.id} breaks`,
      );
    }
  }
}

export function requireProvingRuns(
  points: readonly PuniProofPoint[],
  source: { readonly snapshot: string | undefined; readonly commit: string | undefined },
): void {
  const at = (commit: string | undefined, snapshot: string | undefined) =>
    `${commit ?? 'the reviewed commit'}${snapshot === undefined ? ' with no snapshot' : ` with snapshot ${snapshot}`}`;
  for (const { id, proof } of points) {
    const tests = proof !== undefined && 'tests' in proof ? proof.tests : [];
    for (const { name, run } of tests) {
      const test = `the test ${name} of ${id}`;
      if (run === undefined) {
        refuse(`${test} has no run, which every test of a record with the Bug proofs line needs`);
      }
      const commitDiffers = source.commit !== undefined && run.commit !== source.commit;
      if (commitDiffers || run.snapshot !== source.snapshot) {
        refuse(
          `${test} ran at ${at(run.commit, run.snapshot)}, not at the reviewed source ${at(source.commit, source.snapshot)}`,
        );
      }
    }
  }
}

export type PuniReviewPointsContext = Omit<PuniReviewProofContext, 'points'> & {
  readonly points?: PuniReviewProofContext['points'] | undefined;
};

export function proofContextOf({
  points,
  ...proving
}: PuniReviewPointsContext): PuniReviewProofContext | undefined {
  if (points !== undefined) return { points, ...proving };
  if (proving.mark === undefined) return undefined;
  return refuse(
    'a record with the Bug proofs line must carry its puni-points block, which is missing',
  );
}

export function requireGeneratedBugProofs(
  line: string | undefined,
  { bugProofs }: Pick<PuniReviewRecord, 'bugProofs'>,
): void {
  const generated = bugProofs === undefined ? undefined : bugProofsText(bugProofs);
  if (line !== generated) {
    refuse(
      `the Bug proofs line must be generated from the puni-points block, which gives ${generated ?? 'none'}`,
    );
  }
}

export function requireReviewedCommit(
  { bugProofs }: Pick<PuniReviewRecord, 'bugProofs'>,
  commit: string | undefined,
): void {
  if (bugProofs !== undefined && commit === undefined) {
    refuse('a record with the Bug proofs line must name its reviewed commit in its front matter');
  }
}
