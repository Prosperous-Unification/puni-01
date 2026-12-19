import type { PuniFrontMatter } from '@puni-monorepo/shared-checkout';
import { percentText } from '@puni-monorepo/shared-points';
import {
  buildReportInPercent,
  handoffReferences,
  type PuniBuildReport,
  isBuildReport,
  isPlanForm2Schema,
  leavesOf,
  listSuperseded,
  type PuniPlanForm2,
  type PuniRecordFile,
  type PuniRecordStatus,
} from '@puni-monorepo/shared-records';
import { posix } from 'node:path';
import {
  acceptedForm2Digest,
  form2Digest,
  judgeForm2Acceptance,
  mergeAuthorityOf,
} from './acceptance';
import { leastTakenScore } from './leaf-take';

export type PuniBuildClaim = 'start' | 'resume' | 'answer';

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

/** Recognizes accepted form-2 plans through version 9 as inputs to build reports. */
export const isBuiltPlan = (
  document: unknown,
): document is Extract<PuniPlanForm2, { plan: unknown }> =>
  typeof document === 'object' &&
  document !== null &&
  isPlanForm2Schema(Reflect.get(document, 'schema')) &&
  Reflect.get(document, 'outcome') === 'accepted';

/** Journals and reports for version 9 identify the accepted authority as well as the work. */
export function buildDigest(document: Extract<PuniPlanForm2, { plan: unknown }>): string {
  return document.schema === 'puni.plan/9'
    ? acceptedForm2Digest(document)
    : form2Digest(document.plan, document.points);
}

/** Checks the cited work against the accepted plan. Versioned handoffs require matching authority, a PR receipt per code leaf and a review of the gated revision. Historical reports use their original evidence. */
export function judgeBuildReport(
  document: Extract<PuniPlanForm2, { plan: unknown }>,
  path: string,
  filed: PuniBuildReport,
): string | undefined {
  const report = buildReportInPercent(filed);
  if (report.plan.digest !== buildDigest(document)) {
    return `it names the digest ${report.plan.digest}, not the plan's`;
  }
  if (posix.basename(report.plan.path) !== posix.basename(path)) {
    return `it names the plan ${report.plan.path}, not ${path}`;
  }
  if (report.schema === 'puni.assessment/6') {
    if (document.schema !== 'puni.plan/9') return 'the handoff needs a version 9 plan';
    if (
      report.target.branch !== document.deliveryTarget.branch ||
      report.target.repository !== document.deliveryTarget.repository
    )
      return 'the handoff contradicts the accepted delivery target';
    const acceptanceProblem = judgeForm2Acceptance(document);
    if (acceptanceProblem) return acceptanceProblem;
    const authority = mergeAuthorityOf(document);
    if ('problem' in authority || authority.source !== report.authority)
      return 'the report contradicts the accepted merge authority';
    const refs = handoffReferences(document);
    if (
      JSON.stringify(refs.decisions) !== JSON.stringify(report.decisions) ||
      JSON.stringify(refs.followUp) !== JSON.stringify(report.followUp)
    )
      return 'the report contradicts the accepted decisions or follow-up';
    if (report.gate.revision !== report.review.revision)
      return 'the proving review and gate differ';
    const leaves = leavesOf(document.plan.workItems);
    if (leaves.length !== report.leaves.length)
      return 'the handoff must identify exactly the accepted leaves';
    const planned = leaves.filter(({ delivery }) => delivery === 'pr');
    if (
      planned.length !== report.deliveries.length ||
      new Set(report.deliveries.map(({ pull }) => pull)).size !== planned.length
    )
      return 'the handoff must identify each delivered PR once';
    for (const { number } of planned) {
      const receipt = report.deliveries.find((one) => one.number === number);
      const leaf = report.leaves.find((one) => one.number === number);
      if (
        !receipt ||
        leaf?.commits?.at(-1) !== receipt.merged ||
        !receipt.pull.startsWith(`https://github.com/${document.deliveryTarget.repository}/pull/`)
      )
        return `the PR receipt differs from the accepted target or landed revision for leaf ${number}`;
    }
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
      return `it cites the score ${percentText(last)} of leaf ${leaf.number}, under ${percentText(leastTakenScore)}`;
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

/** A plan record as filed in the records repository, read as far as a build report needs it. */
export interface PuniFiledPlan {
  readonly path: string;
  readonly frontMatter: PuniFrontMatter;
  /** What its data block holds, or `undefined` where it holds nothing that reads. */
  readonly document: unknown;
}

const fileNameOf = (path: string): string => posix.basename(posix.normalize(path));

function fieldOf({ frontMatter }: PuniFiledPlan, key: string): string | undefined {
  if (!('fields' in frontMatter)) return undefined;
  return frontMatter.fields.find((field) => field.key === key)?.value;
}

/**
 * Every build report among `records` that claims `plan`. A report claims the plan its named file
 * name resolves to among `plans`, whatever digest it carries, so a damaged report is still found.
 * A report whose file name resolves to no filed plan claims by digest, and only the one filed plan
 * that carries it: a plan of identical content under another file name shares the digest, so
 * neither claims the other's report.
 */
export function reportsClaimingPlan(
  records: readonly PuniRecordFile[],
  readData: (record: PuniRecordFile) => unknown,
  plans: readonly PuniFiledPlan[],
  plan: PuniFiledPlan,
): readonly PuniBuildReport[] {
  const name = fileNameOf(plan.path);
  return records
    .filter(({ kind }) => kind === 'assessment')
    .map(readData)
    .filter(isBuildReport)
    .filter((report) => {
      const named = fileNameOf(report.plan.path);
      if (plans.some(({ path }) => fileNameOf(path) === named)) return named === name;
      const carriers = plans.filter(
        ({ document }) => isBuiltPlan(document) && buildDigest(document) === report.plan.digest,
      );
      return carriers.length === 1 && carriers[0] === plan;
    });
}

const acceptedStatuses: readonly string[] = ['020-confirmed', '030-in-progress', '040-completed'];

/** Whether `plan` was accepted, as the status table's moves say: see {@link acceptedSuccessor}. */
function isAccepted(plan: PuniFiledPlan): boolean {
  const status = fieldOf(plan, 'status');
  if (status === undefined || !acceptedStatuses.includes(status)) return false;
  return status !== '040-completed' || fieldOf(plan, 'prev-status') !== '010-draft';
}

/** The successor `plan`'s `superseded-by` names, where that successor's `supersedes` names it back. */
function reciprocalSuccessor(
  plans: readonly PuniFiledPlan[],
  plan: PuniFiledPlan,
): PuniFiledPlan | undefined {
  const successor = fieldOf(plan, 'superseded-by');
  if (successor === undefined) return undefined;
  const name = fileNameOf(plan.path);
  return plans.find(
    (candidate) =>
      fileNameOf(candidate.path) === fileNameOf(successor) &&
      listSuperseded(fieldOf(candidate, 'supersedes') ?? '').some(
        (superseded) => fileNameOf(superseded) === name,
      ),
  );
}

/**
 * The file name of the accepted plan that replaced `plan`, or `undefined` where none did; the one
 * home of this condition, so the build-report rule, the build's refusal and the cleanup of
 * `040-completed` cannot drift, and each takes any successor it returns as sufficient.
 *
 * A successor counts only where the link holds both ways: `plan`'s `superseded-by` names it and its
 * `supersedes` names `plan` back. It is accepted when its `status` is `020-confirmed`,
 * `030-in-progress` or `040-completed`, the moves of the status table that follow acceptance. One
 * in `040-completed` whose `prev-status` is `010-draft` is a draft that was dropped or replaced and
 * closed unconfirmed; it was never accepted, so it closes nothing. Only the records as they stand
 * are read, no history. Where the successor is not accepted, its own reciprocal successor is tried,
 * and so on along the chain until a plan already seen: a draft that an accepted plan replaced
 * passes the closure on to that plan.
 */
export function acceptedSuccessor(
  plans: readonly PuniFiledPlan[],
  plan: PuniFiledPlan,
): string | undefined {
  const seen = new Set<PuniFiledPlan>([plan]);
  for (
    let successor = reciprocalSuccessor(plans, plan);
    successor !== undefined && !seen.has(successor);
    successor = reciprocalSuccessor(plans, successor)
  ) {
    if (isAccepted(successor)) return fileNameOf(successor.path);
    seen.add(successor);
  }
  return undefined;
}
