import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { canonicalJson, sha256 } from '@puni-monorepo/shared-workflow';
import type { PuniWorkflowPointCriterion } from './criteria';
import { discoveryIsOver, judgeCandidates, mergedCandidates } from './finding';
import {
  isUndone,
  needsOwner,
  type PuniWorkflowPoint,
  type PuniWorkflowPointCandidate,
  rankedPoints,
} from './point';
import type {
  applyClaims,
  findReplySchema,
  mergeReplySchema,
  ownerDecisionSchema,
  scoreReplySchema,
  verifyReplySchema,
} from './replies';
import { claimApplied, decidedPoints, scoredPoints, verifiedPoints } from './resolving';

export interface PuniWorkflowPointProgress {
  readonly points: readonly PuniWorkflowPoint[];
  readonly candidates: readonly PuniWorkflowPointCandidate[];
  readonly added: readonly number[];
  readonly passes: number;
}

export type PuniWorkflowPointStepResult<Code extends string> =
  | { readonly update: Partial<PuniWorkflowPointProgress> }
  | { readonly code: Code; readonly reason: string };

function taken<Value, Code extends string>(
  judged: PuniValueOrProblem<Value>,
  code: Code,
  update: (value: Value) => Partial<PuniWorkflowPointProgress>,
): PuniWorkflowPointStepResult<Code> {
  return judged.problem === undefined
    ? { update: update(judged.value) }
    : { code, reason: judged.problem };
}

const idsOf = (criteria: readonly PuniWorkflowPointCriterion[]) => criteria.map(({ id }) => id);

const runAfter = (added: readonly number[]): number => added.length + 1;

export function findInput(
  subject: unknown,
  criteria: readonly PuniWorkflowPointCriterion[],
  added: readonly number[],
) {
  return { subject, criteria, run: runAfter(added) };
}

export function takeFound(
  { run, candidates }: typeof findReplySchema.infer,
  added: readonly number[],
  criteria: readonly PuniWorkflowPointCriterion[],
  alwaysEvidence = false,
): PuniWorkflowPointStepResult<'candidates' | 'run'> {
  if (run !== runAfter(added)) {
    const reason = `the reply answers run ${String(run)}; this is run ${String(runAfter(added))}`;
    return { code: 'run', reason };
  }
  const judged = judgeCandidates(candidates, idsOf(criteria));
  const bare = alwaysEvidence
    ? candidates.find(({ evidence }) => evidence.length === 0)
    : undefined;
  if (judged.problem === undefined && bare !== undefined) {
    return { code: 'candidates', reason: `"${bare.title}" cites no evidence` };
  }
  return taken(judged, 'candidates', (found) =>
    found.length === 0 ? { added: [...added, 0] } : { candidates: found },
  );
}

export function mergeInput({
  points,
  candidates,
}: Pick<PuniWorkflowPointProgress, 'points' | 'candidates'>) {
  return {
    pool: points.map(({ id, kind, title, evidence }) => ({ id, kind, title, evidence })),
    candidates,
  };
}

export function takeMerged(
  { duplicates }: typeof mergeReplySchema.infer,
  { points, candidates, added }: Omit<PuniWorkflowPointProgress, 'passes'>,
  options: Parameters<typeof mergedCandidates>[3] = {},
): PuniWorkflowPointStepResult<'duplicates'> {
  return taken(
    mergedCandidates(points, candidates, duplicates, options),
    'duplicates',
    (merged) => ({
      points: merged,
      candidates: [],
      added: [...added, merged.length - points.length],
    }),
  );
}

// The task that finds points: `find-code` in a code review, whose finders may prove bugs, else `find`.
export type PuniFinder = 'find' | 'find-code';

/** Back to `finder` while discovery continues, so no round of a code review falls back to `find`. */
export function afterDiscovery(
  { added, points }: Pick<PuniWorkflowPointProgress, 'added' | 'points'>,
  maxRuns: number,
  { finder = 'find' }: { readonly finder?: PuniFinder } = {},
): PuniFinder | 'score' | 'none' {
  if (!discoveryIsOver(added, maxRuns)) return finder;
  return points.length === 0 ? 'none' : 'score';
}

export function takeScores(
  { scores }: typeof scoreReplySchema.infer,
  points: readonly PuniWorkflowPoint[],
): PuniWorkflowPointStepResult<'scores'> {
  return taken(scoredPoints(points, scores), 'scores', (scored) => ({ points: scored }));
}

export function changesToMake(
  points: readonly PuniWorkflowPoint[],
  draft: string,
): readonly PuniWorkflowPoint[] {
  return points.filter((point) => isUndone(point, draft));
}

/** A reply that had any to make is one pass. */
export function takeClaims(
  {
    applied = [],
    cannot = [],
  }: {
    readonly applied?: typeof applyClaims.applied.infer | undefined;
    readonly cannot?: typeof applyClaims.cannot.infer | undefined;
  },
  { points, passes }: Pick<PuniWorkflowPointProgress, 'points' | 'passes'>,
  before: string,
): PuniWorkflowPointStepResult<'claims'> {
  const isPass = changesToMake(points, before).length > 0;
  return taken(claimApplied(points, before, { applied, cannot }), 'claims', (claimed) => ({
    points: claimed,
    passes: isPass ? passes + 1 : passes,
  }));
}

function verifyDigest(
  points: readonly PuniWorkflowPoint[],
  draft: string,
  context?: string,
): string {
  const claims = [draft, changesToMake(points, draft)];
  return sha256(canonicalJson(context === undefined ? claims : [...claims, context]));
}

/** Includes the evidence context in the digest when the caller pins it. */
export function verifyInput(
  subject: unknown,
  criteria: readonly PuniWorkflowPointCriterion[],
  points: readonly PuniWorkflowPoint[],
  draft: string,
  context?: string,
) {
  return {
    subject,
    criteria,
    points: changesToMake(points, draft),
    known: points.map(({ title }) => title),
    digest: verifyDigest(points, draft, context),
  };
}

/** Requires the reply to name the same draft and evidence context that the verifier received. */
export function takeChecks(
  reply: typeof verifyReplySchema.infer,
  points: readonly PuniWorkflowPoint[],
  draft: string,
  criteria: readonly PuniWorkflowPointCriterion[],
  context?: string,
): PuniWorkflowPointStepResult<'another-digest' | 'checks'> {
  const digest = verifyDigest(points, draft, context);
  if (reply.digest !== digest) {
    const reason = `the reply is of ${reply.digest}; the draft and the changes to check are ${digest}`;
    return { code: 'another-digest', reason };
  }
  return taken(verifiedPoints(points, draft, reply, idsOf(criteria)), 'checks', (verified) => ({
    points: verified,
  }));
}

export function mayRedo(
  { points, passes }: Pick<PuniWorkflowPointProgress, 'points' | 'passes'>,
  draft: string,
  rounds: number,
): boolean {
  return changesToMake(points, draft).length > 0 && passes < rounds;
}

export function openPoints(
  points: readonly PuniWorkflowPoint[],
  draft: string,
): readonly PuniWorkflowPoint[] {
  return points.filter((point) => needsOwner(point) || isUndone(point, draft));
}

export function reviewInput(points: readonly PuniWorkflowPoint[], draft: string) {
  const open = openPoints(points, draft);
  return {
    needsYou: rankedPoints(open),
    resolved: rankedPoints(points.filter((point) => !open.includes(point))),
  };
}

export function acceptProblem(
  points: readonly PuniWorkflowPoint[],
  draft: string,
  { decisions, notes }: { readonly decisions: readonly unknown[]; readonly notes: string },
): { readonly code: 'accept-alone' | 'open-points'; readonly reason: string } | undefined {
  if (decisions.length > 0 || notes.trim() !== '') {
    return {
      code: 'accept-alone',
      reason: 'a draft accepted takes no decisions or feedback; send it back first',
    };
  }
  const open = openPoints(points, draft);
  if (open.length === 0) return undefined;
  const ids = open.map(({ id }) => id).join(', ');
  return { code: 'open-points', reason: `these points are not resolved and done: ${ids}` };
}

export function takeDecisions(
  points: readonly PuniWorkflowPoint[],
  decisions: readonly (typeof ownerDecisionSchema.infer)[],
): PuniWorkflowPointStepResult<'decisions'> {
  return taken(decidedPoints(points, decisions), 'decisions', (decided) => ({
    points: decided,
    passes: 0,
  }));
}
