import {
  type PuniBuildReport,
  leavesOf,
  type PuniPlanForm2,
  type PuniRecordStatus,
} from '@puni-monorepo/shared-records';
import { posix } from 'node:path';
import { form2Digest, judgeForm2Acceptance } from './acceptance';
import { leastTakenScore } from './leaf-take';

/** What a build does with a plan, by the plan's status: start it, resume it, or answer its report. */
export type PuniBuildClaim = 'start' | 'resume' | 'answer';

/**
 * What a build does with the plan `document` whose status is `status`, or why it cannot build
 * it: a confirmed plan starts, one in progress resumes, a completed one answers its report. A plan
 * that is not accepted, or a draft, cannot be built.
 */
export function claimOf(
  document: PuniPlanForm2,
  status: PuniRecordStatus,
): { readonly claim: PuniBuildClaim } | { readonly problem: string } {
  const unaccepted = judgeForm2Acceptance(document);
  if (unaccepted !== undefined) return { problem: `the plan is not accepted: ${unaccepted}` };
  if (status === '020-confirmed') return { claim: 'start' };
  if (status === '030-in-progress') return { claim: 'resume' };
  if (status === '040-completed') return { claim: 'answer' };
  return { problem: `the plan is a ${status} record, not a confirmed one` };
}

/** The digest a build claims a plan of form 2 by: that of its work and points, which its owner accepted. */
export function buildDigest({ plan, points }: Extract<PuniPlanForm2, { plan: unknown }>): string {
  return form2Digest(plan, points);
}

/**
 * Why `report` is no build report of the plan `document`, filed at `path`; nothing when it is. It
 * must name the plan's digest and its file, whatever status directory either path is in, and cite
 * each leaf once: its commits or, for a `record` or `operation`, its result, with its tests and
 * documentation as the plan names them and, for one that changes the repository, its scores, the
 * last of them at least {@link leastTakenScore}, as a leaf is taken.
 */
export function judgeBuildReport(
  document: Extract<PuniPlanForm2, { plan: unknown }>,
  path: string,
  report: PuniBuildReport,
): string | undefined {
  if (report.plan.digest !== buildDigest(document)) {
    return `it names the digest ${report.plan.digest}, not the plan's`;
  }
  if (posix.basename(report.plan.path) !== posix.basename(path)) {
    return `it names the plan ${report.plan.path}, not ${path}`;
  }
  const cited = new Map(report.leaves.map((leaf) => [leaf.number, leaf]));
  if (cited.size !== report.leaves.length) {
    const twice = report.leaves.find(
      (leaf, index) => report.leaves.findIndex(({ number }) => number === leaf.number) !== index,
    );
    return `it cites leaf ${twice?.number ?? ''} more than once`;
  }
  for (const leaf of leavesOf(document.plan.workItems)) {
    const built = cited.get(leaf.number);
    if (built === undefined) return `it cites nothing of leaf ${leaf.number}`;
    if (leaf.delivery === 'record' || leaf.delivery === 'operation') {
      if (built.cited === undefined) return `it cites no result of leaf ${leaf.number}`;
      continue;
    }
    if (built.commits === undefined) return `it cites no commit of leaf ${leaf.number}`;
    const last = built.scores.at(-1);
    if (last === undefined) return `it cites no score of leaf ${leaf.number}`;
    if (last < leastTakenScore) {
      return `it cites the score ${String(last)} of leaf ${leaf.number}, under ${String(leastTakenScore)}`;
    }
    const tests = leaf.tests === undefined || 'none' in leaf.tests ? [] : leaf.tests;
    const missing = tests.map(({ name }) => name).find((name) => !built.tests.includes(name));
    if (missing !== undefined) return `it does not cite the test ${missing} of leaf ${leaf.number}`;
    const docs = leaf.docs === undefined || 'none' in leaf.docs ? [] : leaf.docs;
    const home = docs.find((one) => !built.docs.includes(one));
    if (home !== undefined) return `it does not cite the home ${home} of leaf ${leaf.number}`;
  }
  return undefined;
}
