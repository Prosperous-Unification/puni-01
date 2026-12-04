import {
  type DraftProblem,
  type ReviewProblem,
  takeReview,
  waive,
} from '@puni-monorepo/shared-drafting';
import {
  draftDigest,
  type Plan,
  type PlanNode,
  planReplies,
  type PlanReply,
  type PlanWork,
  pointsOf,
  unsettled,
} from '@puni-monorepo/shared-plan';
import {
  type PlanSettings,
  type ResolvedSettings,
  stressRunsByDefault,
} from '@puni-monorepo/shared-planning';
import {
  acceptProblem,
  afterDiscovery,
  changesToMake,
  mayRedo,
  needsOwner,
  openPoints,
  planCriteria,
  type Point,
  type PointProgress,
  settlePoints,
  takeChecks,
  takeClaims,
  takeDecisions,
  takeFound,
  takeMerged,
  type Taken,
  takeRecommendations,
  takeScores,
} from '@puni-monorepo/shared-points';
import type {
  PlanDocument,
  PlanDraft,
  ReplyTurn,
  StoredReview,
} from '@puni-monorepo/shared-records';
import { type } from 'arktype';
import { judgeDraft } from './draft-checks';
import type { DraftCode } from './draft-problem';

/**
 * What can be wrong with a reply. `schema` is one its node's reply schema does not take;
 * `decisions-unused` is a review that decides points and ends the plan.
 */
export type PlanProblem = DraftProblem<
  | 'schema'
  | DraftCode
  | 'claims'
  | 'run'
  | 'candidates'
  | 'duplicates'
  | 'scores'
  | 'checks'
  | 'decisions'
  | 'decisions-unused'
  | 'accept-alone'
  | 'open-points'
  | ReviewProblem
>;

/** What a reply makes of the plan, or everything wrong with it. */
export type Step = Plan | { readonly problems: readonly PlanProblem[] };

/** A reply's plan, its reply kept, and the settings and turn it is taken under. */
export interface Taking {
  readonly plan: Plan;
  readonly settings: ResolvedSettings<PlanSettings>;
  readonly turn: ReplyTurn;
}

/** A plan's draft, with how far its stress test is. */
interface Drafted extends PointProgress {
  readonly draft: PlanDraft;
}

/** What every document of a plan holds, however it ends. */
function keptOf(
  document: PlanDocument,
  points: readonly Point[],
  reviews: readonly StoredReview[],
) {
  const { schema, revision, run, derivedFrom, replaces, unchecked, settings, rounds } = document;
  const stress: PlanDocument['stress'] = document.stress === 'off' ? 'off' : { points };
  const kept = { schema, revision, run, derivedFrom, replaces, unchecked, settings, rounds };
  return { ...kept, reviews, stress };
}

/** The plan with `drafted`, its next reply from `next`. */
function goTo(
  { plan }: Taking,
  next: PlanWork['next'],
  { draft, points, candidates, added, passes }: Drafted,
  reviews = plan.document.reviews,
): Plan {
  const document = { ...keptOf(plan.document, points, reviews), ...unsettled(draft) };
  return { ...plan, document, work: { next, candidates, added, passes } };
}

/** The ids of the points settled by an option that cannot be undone. */
function irreversible(points: readonly Point[]): readonly string[] {
  return points
    .filter(({ options, resolution }) =>
      options.some(({ id, reversible }) => id === resolution?.option && !reversible),
    )
    .map(({ id }) => id);
}

/**
 * The plan before its owner. Where the settings waive that, it is in force at once, or abandoned
 * naming the points only an owner could close.
 */
function toOwner(taking: Taking, drafted: Drafted): Plan {
  const { plan, settings } = taking;
  const { draft, points } = drafted;
  const acceptance = waive(settings, irreversible(points));
  if (acceptance === undefined) return goTo(taking, 'review', drafted);
  const open = openPoints(points, draftDigest(draft));
  const filed = goTo(taking, 'file', drafted);
  const kept = keptOf(plan.document, points, plan.document.reviews);
  const reason = `Acceptance is waived, and these points need an owner: ${open.map(({ id }) => id).join(', ')}.`;
  return open.length > 0
    ? { ...filed, document: { ...kept, outcome: 'abandoned', reason, plan: draft } }
    : { ...filed, document: { ...kept, outcome: 'accepted', plan: draft, acceptance } };
}

/** To the node that makes or checks the changes decided, else to the owner. One who is not asked is not waited for. */
function toChanges(
  taking: Taking,
  drafted: Drafted,
  next: 'draft' | 'verify',
  isWanted = changesToMake(drafted.points, draftDigest(drafted.draft)).length > 0,
): Plan {
  const isStuck = taking.settings.values.acceptance === 'waived' && drafted.points.some(needsOwner);
  return isWanted && !isStuck ? goTo(taking, next, drafted) : toOwner(taking, drafted);
}

/** `drafted` with what a step of the stress test changed, or why its reply is refused. */
function changed<Code extends PlanProblem['code']>(
  drafted: Drafted,
  taken: Taken<Code>,
  then: (next: Drafted) => Plan,
): Step {
  return 'update' in taken
    ? then({ ...drafted, ...taken.update })
    : { problems: [{ code: taken.code, reason: taken.reason }] };
}

/** To another run of discovery, to the scorer, or to the owner where nothing was found. */
function onward(taking: Taking, drafted: Drafted): Plan {
  const next = afterDiscovery(drafted, taking.settings.values.stress.runs ?? stressRunsByDefault);
  return next === 'none' ? toOwner(taking, drafted) : goTo(taking, next, drafted);
}

/** Takes the reply of `draft`: the first is stress-tested unless that is off, and a later one is looked through for its changes. */
function takeDraft(taking: Taking, reply: PlanReply['draft']): Step {
  const { plan, settings } = taking;
  const { document, work } = plan;
  const judged = judgeDraft(reply.draft, plan, settings.values.leaf.maxDays);
  const points = pointsOf(document.stress);
  const before = document.plan === undefined ? '' : draftDigest(document.plan);
  const claimed = takeClaims(reply, { points, passes: work.passes }, before);
  if ('problems' in judged || 'code' in claimed) {
    const problems: readonly PlanProblem[] = [
      ...('problems' in judged ? judged.problems : []),
      ...('code' in claimed ? [claimed] : []),
    ];
    return { problems };
  }
  const drafted = { ...work, points, ...claimed.update, draft: judged.draft };
  return document.stress !== 'off' && work.added.length === 0
    ? goTo(taking, 'find', drafted)
    : toChanges(taking, drafted, 'verify');
}

/** Takes the reply of `score`, then settles every point the rules settle. */
function takeScored(taking: Taking, drafted: Drafted, reply: PlanReply['score']): Step {
  const { acceptance, stress } = taking.settings.values;
  return changed(drafted, takeScores(reply, drafted.points), (scored) => {
    const points =
      acceptance === 'waived'
        ? takeRecommendations(scored.points)
        : settlePoints(scored.points, stress);
    return toChanges(taking, { ...scored, points }, 'draft');
  });
}

/** Takes the reply of `review`, the owner's. */
function takeVerdict(taking: Taking, drafted: Drafted, reply: PlanReply['review']): Step {
  const { draft, points } = drafted;
  const { decisions = [], ...review } = reply;
  const digest = draftDigest(draft);
  const taken = takeReview(review, [draft, points], taking.turn, decisions.length > 0);
  const problems: PlanProblem[] = 'problems' in taken ? [...taken.problems] : [];
  if (reply.verdict === 'accept') {
    const problem = acceptProblem(points, digest, { decisions, notes: reply.notes ?? '' });
    if (problem !== undefined) problems.push(problem);
  } else if (reply.verdict !== 'revise' && decisions.length > 0) {
    const reason = `to ${reply.verdict} the plan, the review must decide no point`;
    problems.push({ code: 'decisions-unused', reason });
  }
  const decided = reply.verdict === 'revise' ? takeDecisions(points, decisions) : { update: {} };
  if ('code' in decided) problems.push(decided);
  if (problems.length > 0 || 'problems' in taken || 'code' in decided) return { problems };
  const { document } = taking.plan;
  const reviews = [...document.reviews, taken.review];
  if (taken.ending.outcome === 'revise') {
    const next = { ...drafted, ...decided.update };
    const isWanted =
      taken.review.notes !== undefined || changesToMake(next.points, digest).length > 0;
    return goTo(taking, isWanted ? 'draft' : 'review', next, reviews);
  }
  const ended = { ...keptOf(document, points, reviews), ...taken.ending, plan: draft };
  return { ...goTo(taking, 'file', drafted), document: ended };
}

/** Takes the reply of `find`. */
function takeFind(taking: Taking, drafted: Drafted, reply: PlanReply['find']): Step {
  return changed(drafted, takeFound(reply, drafted.added, planCriteria), (next) =>
    next.candidates.length > 0 ? goTo(taking, 'merge', next) : onward(taking, next),
  );
}

/** Takes the reply of `merge`. */
function takeMerge(taking: Taking, drafted: Drafted, reply: PlanReply['merge']): Step {
  return changed(drafted, takeMerged(reply, drafted), (next) => onward(taking, next));
}

/** Takes the reply of `verify`: a change that is not there is made again while passes are left. */
function takeVerify(taking: Taking, drafted: Drafted, reply: PlanReply['verify']): Step {
  const digest = draftDigest(drafted.draft);
  const { rounds } = taking.settings.values.stress;
  return changed(drafted, takeChecks(reply, drafted.points, digest, planCriteria), (next) =>
    toChanges(taking, next, 'draft', mayRedo(next, digest, rounds)),
  );
}

/** Takes `given` by `schema`, or refuses it. */
function parsed<Reply>(
  schema: (given: unknown) => Reply | type.errors,
  given: unknown,
  then: (reply: Reply) => Step,
): Step {
  const reply = schema(given);
  return reply instanceof type.errors
    ? { problems: [{ code: 'schema', reason: reply.summary }] }
    : then(reply);
}

/** What the reply `given` of `node` makes of the plan. Only `draft` comes before there is a draft. */
export function take(taking: Taking, node: PlanNode, given: unknown): Step {
  const { document, work } = taking.plan;
  const { plan: draft } = document;
  const { draft: draftReply, find, merge, score, verify, review } = planReplies;
  if (node === 'draft' || draft === undefined) {
    return parsed(draftReply, given, (reply) => takeDraft(taking, reply));
  }
  const { candidates, added, passes } = work;
  const drafted = { draft, points: pointsOf(document.stress), candidates, added, passes };
  switch (node) {
    case 'find':
      return parsed(find, given, (reply) => takeFind(taking, drafted, reply));
    case 'merge':
      return parsed(merge, given, (reply) => takeMerge(taking, drafted, reply));
    case 'score':
      return parsed(score, given, (reply) => takeScored(taking, drafted, reply));
    case 'verify':
      return parsed(verify, given, (reply) => takeVerify(taking, drafted, reply));
    case 'review':
      return parsed(review, given, (reply) => takeVerdict(taking, drafted, reply));
  }
}
