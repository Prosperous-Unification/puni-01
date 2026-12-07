import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { canonicalJson, sha256 } from '@puni-monorepo/shared-workflow';
import type { PuniWorkflowPointCriterion } from './criteria';
import { discoveryIsOver, judgeCandidates, mergeCandidates } from './finding';
import {
  isUndone,
  needsOwner,
  type PuniWorkflowPoint,
  type PuniWorkflowPointCandidate,
  rankPoints,
} from './point';
import type {
  applyClaims,
  findReplySchema,
  mergeReplySchema,
  ownerDecisionSchema,
  scoreReplySchema,
  verifyReplySchema,
} from './replies';
import { claimApplied, decidePoints, scorePoints, verifyPoints } from './resolving';

/**
 * The points as a run finds and resolves them, with the candidates waiting to be merged, how many
 * points each discovery run added, and how often the subject was changed since its owner last
 * answered.
 */
export interface PuniWorkflowPointProgress {
  readonly points: readonly PuniWorkflowPoint[];
  readonly candidates: readonly PuniWorkflowPointCandidate[];
  readonly added: readonly number[];
  readonly passes: number;
}

/** What a step makes of a reply: what it changes in the run, or what is wrong with the reply under a fixed code. */
export type PuniWorkflowPointStepResult<Code extends string> =
  | { readonly update: Partial<PuniWorkflowPointProgress> }
  | { readonly code: Code; readonly reason: string };

/** `judged` as what it changes, or as a problem under `code`. */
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

/** The discovery run after those that added `added` points each, from 1. */
const runAfter = (added: readonly number[]): number => added.length + 1;

/** What a finder is shown: the subject, what it is judged by, and which run this is. */
export function findInput(
  subject: unknown,
  criteria: readonly PuniWorkflowPointCriterion[],
  added: readonly number[],
) {
  return { subject, criteria, run: runAfter(added) };
}

/** Takes what a finder found in the run it was asked for. `alwaysEvidence` makes a point of any kind cite some. */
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

/** What a merger is shown: the known points and the new candidates. */
export function mergeInput({
  points,
  candidates,
}: Pick<PuniWorkflowPointProgress, 'points' | 'candidates'>) {
  return {
    pool: points.map(({ id, kind, title, evidence }) => ({ id, kind, title, evidence })),
    candidates,
  };
}

/** Takes which candidates are duplicates, and merges them all. */
export function takeMerged(
  { duplicates }: typeof mergeReplySchema.infer,
  { points, candidates, added }: Omit<PuniWorkflowPointProgress, 'passes'>,
): PuniWorkflowPointStepResult<'duplicates'> {
  return taken(mergeCandidates(points, candidates, duplicates), 'duplicates', (merged) => ({
    points: merged,
    candidates: [],
    added: [...added, merged.length - points.length],
  }));
}

/** Where discovery leads: another run, the scorer, or nowhere, where nothing was found. */
export function afterDiscovery(
  { added, points }: Pick<PuniWorkflowPointProgress, 'added' | 'points'>,
  maxRuns: number,
): 'find' | 'score' | 'none' {
  if (!discoveryIsOver(added, maxRuns)) return 'find';
  return points.length === 0 ? 'none' : 'score';
}

/** Takes the scorer's impacts and weights. */
export function takeScores(
  { scores }: typeof scoreReplySchema.infer,
  points: readonly PuniWorkflowPoint[],
): PuniWorkflowPointStepResult<'scores'> {
  return taken(scorePoints(points, scores), 'scores', (scored) => ({ points: scored }));
}

/** The decided changes that the draft with the digest `draft` was not seen to hold. */
export function changesToMake(
  points: readonly PuniWorkflowPoint[],
  draft: string,
): readonly PuniWorkflowPoint[] {
  return points.filter((point) => isUndone(point, draft));
}

/**
 * Takes an applier's claims about the changes the draft `before` did not hold. A reply that had any
 * to make is one pass.
 */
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

/** The digest of what a verifier of the draft `draft` looks for, which its reply must name: the draft and the changes. */
function verifyDigest(points: readonly PuniWorkflowPoint[], draft: string): string {
  return sha256(canonicalJson([draft, changesToMake(points, draft)]));
}

/** What a verifier of the draft `draft` is shown: the changes to look for, the titles of every point, and the digest to name. */
export function verifyInput(
  subject: unknown,
  criteria: readonly PuniWorkflowPointCriterion[],
  points: readonly PuniWorkflowPoint[],
  draft: string,
) {
  return {
    subject,
    criteria,
    points: changesToMake(points, draft),
    known: points.map(({ title }) => title),
    digest: verifyDigest(points, draft),
  };
}

/** Takes a verifier's checks of the draft `draft`; those of another draft, or of other changes, are refused. */
export function takeChecks(
  reply: typeof verifyReplySchema.infer,
  points: readonly PuniWorkflowPoint[],
  draft: string,
  criteria: readonly PuniWorkflowPointCriterion[],
): PuniWorkflowPointStepResult<'another-digest' | 'checks'> {
  const digest = verifyDigest(points, draft);
  if (reply.digest !== digest) {
    const reason = `the reply is of ${reply.digest}; the draft and the changes to check are ${digest}`;
    return { code: 'another-digest', reason };
  }
  return taken(verifyPoints(points, draft, reply, idsOf(criteria)), 'checks', (verified) => ({
    points: verified,
  }));
}

/** Whether changes the draft `draft` lacks are made again, rather than shown to the owner: at most `rounds` passes are. */
export function mayRedo(
  { points, passes }: Pick<PuniWorkflowPointProgress, 'points' | 'passes'>,
  draft: string,
  rounds: number,
): boolean {
  return changesToMake(points, draft).length > 0 && passes < rounds;
}

/** The points that keep the draft `draft` from being accepted: those waiting for their owner, and those whose change was not seen in it. */
export function openPoints(
  points: readonly PuniWorkflowPoint[],
  draft: string,
): readonly PuniWorkflowPoint[] {
  return points.filter((point) => needsOwner(point) || isUndone(point, draft));
}

/** The points as the owner of the draft `draft` is shown them, each part ranked. */
export function reviewInput(points: readonly PuniWorkflowPoint[], draft: string) {
  const open = openPoints(points, draft);
  return {
    needsYou: rankPoints(open),
    resolved: rankPoints(points.filter((point) => !open.includes(point))),
  };
}

/** Why the draft `draft` cannot be accepted by a reply with `decisions` and `notes`, or `undefined`. */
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

/** Takes the owner's decisions, after which the passes are counted anew. */
export function takeDecisions(
  points: readonly PuniWorkflowPoint[],
  decisions: readonly (typeof ownerDecisionSchema.infer)[],
): PuniWorkflowPointStepResult<'decisions'> {
  return taken(decidePoints(points, decisions), 'decisions', (decided) => ({
    points: decided,
    passes: 0,
  }));
}
