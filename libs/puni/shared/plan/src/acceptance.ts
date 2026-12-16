import { digestOfDraft, judgeAcceptance } from '@puni-monorepo/shared-drafting';
import { planStrictnessDefaults, pinnedPlanSettings } from '@puni-monorepo/shared-planning';
import {
  routinePlanningResolution,
  delegatedForOwner,
  openPoints,
  type PuniWorkflowPoint,
} from '@puni-monorepo/shared-points';
import { type } from 'arktype';
import {
  inPercent,
  type PuniPlanForm2,
  type PuniPlanMergeDecision,
  type PuniPlanningProofs,
  type PuniPlanForm2Draft,
} from '@puni-monorepo/shared-records';
import { riskReasonOf } from './plan-risk';

export function form2Digest(
  plan: PuniPlanForm2Draft,
  points: readonly PuniWorkflowPoint[],
): string {
  return digestOfDraft([plan, points]);
}

/** Binds the approved draft and recorded merge decision to the acceptance digest. */
export function acceptedForm2Digest({
  plan,
  points,
  replaces,
  reshaped,
  size,
  mergeDecision,
  proofs,
}: Pick<PuniPlanForm2, 'replaces' | 'reshaped' | 'size'> & {
  readonly mergeDecision?: PuniPlanMergeDecision | undefined;
  readonly proofs?: PuniPlanningProofs | undefined;
  readonly plan: PuniPlanForm2Draft;
  readonly points: readonly PuniWorkflowPoint[];
}): string {
  return digestOfDraft([
    plan,
    points,
    {
      replaces,
      reshaped,
      size,
      ...(mergeDecision === undefined ? {} : { mergeDecision }),
      ...(proofs === undefined ? {} : { proofs }),
    },
  ]);
}

/** The bars of `autonomy.accept` in the settings a plan was filed under; other keys may be there. */
const filedAcceptBars = type({
  values: {
    'autonomy?': { 'accept?': { ownerAt: '0 <= number <= 100', agentFrom: '0 <= number <= 100' } },
  },
});

function acceptBarsOf(settings: unknown) {
  const read = filedAcceptBars(settings);
  return read instanceof type.errors ? undefined : read.values.autonomy?.accept;
}

/**
 * A plan a point makes risky is accepted by its owner, never waived; so is one whose points agents
 * decided for the owner, unless each is under the bars of its settings' `autonomy.accept`.
 */
export function judgeForm2Acceptance(document: PuniPlanForm2): string | undefined {
  if (document.outcome !== 'accepted') return `it is ${document.outcome}`;
  const { plan, points, acceptance } = document;
  const open = openPoints(points, digestOfDraft(plan)).map(({ id }) => id);
  if (open.length > 0) return `these points are not resolved and done: ${open.join(', ')}`;
  if (document.schema === 'puni.plan/8') {
    const { mergeDecision, acceptedDigest } = document;
    if (plan.mayMerge !== (mergeDecision?.by === 'puni'))
      return 'merge authority differs from the owner decision';
    if (mergeDecision !== undefined) {
      const stamp = document.rounds.find(({ id }) => id === mergeDecision.round);
      if (
        stamp?.actor.kind !== 'person' ||
        stamp.made.kind !== 'handedOut' ||
        !['ask', 'feel', 'review'].includes(stamp.node)
      )
        return 'merge authority needs a personal owner reply';
    }
    if (acceptedDigest !== acceptedForm2Digest(document))
      return 'accepted plan digest differs from the decision evidence';
    if (document.size === 'risky' && acceptance.kind === 'waived')
      return 'a risky plan needs owner acceptance';
    if ('strictnessSettings' in document.settings) {
      const pin = pinnedPlanSettings(document.settings);
      if (pin.settings === undefined) return pin.problem;
      const { strictnessSettings: policy, source, commit, digest } = pin.settings;
      if (policy.migrationCompatibility === undefined) {
        const personallyApproved = (node: string, round?: string) =>
          document.rounds.some(
            (stamp) =>
              (round === undefined || stamp.id === round) &&
              stamp.node === node &&
              stamp.made.kind === 'handedOut' &&
              stamp.actor.kind === 'person',
          );
        if (
          policy.owner.requireInterviewApproval &&
          (!document.approvedInterview || !personallyApproved('feel'))
        )
          return 'the pinned interview needs personal approval';
        if (document.size !== 'risky' && points.some((point) => riskReasonOf(point) !== undefined))
          return 'the plan carries an unresolved risk and needs risky review';
        for (const point of points.filter(({ resolution }) => resolution?.effect === 'change')) {
          const proof = document.proofs?.[point.id];
          if (
            !proof ||
            !document.rounds.some(({ id, node }) => id === proof.round && node === 'verify')
          )
            return `${point.id} needs a verification round`;
          if (
            proof.draft !== point.verification?.draft &&
            (document.size === 'risky' ||
              policy.verification.recheck === 'full-draft' ||
              !plan.workItems.some(({ number }) => proof.anchor === `workItem:${number}`))
          )
            return `${point.id} needs proof on the accepted draft`;
        }
        if (
          document.size === 'risky' &&
          (document.approvedDesign?.digest !== digestOfDraft(plan.design) ||
            !['design', 'ask'].some((node) =>
              personallyApproved(node, document.approvedDesign?.round),
            ))
        )
          return 'the risky design needs personal approval';
        const floor =
          document.size === 'risky' ? planStrictnessDefaults('strict').points : policy.points;

        for (const point of points) {
          const resolution = point.resolution;
          if (resolution?.by === 'owner') {
            const stamp = document.rounds.find(({ id }) => id === resolution.round);
            if (
              stamp?.actor.kind !== 'person' ||
              stamp.made.kind !== 'handedOut' ||
              !['ask', 'feel', 'review'].includes(stamp.node) ||
              resolution.outcome === 'deferred'
            )
              return `${point.id} needs a resolved personal decision`;
            continue;
          }
          if (!resolution || riskReasonOf(point) !== undefined)
            return `${point.id} needs its owner's decision`;
          const decision = document.rounds.find(({ id }) => id === resolution.round);
          if (decision?.node !== 'score' && decision?.node !== 'feel')
            return `${point.id} needs the round that settled it`;
          const origin = document.rounds.find(({ id }) => id === point.addedIn)?.node;
          const expected = routinePlanningResolution(point, points, {
            resolve: policy.owner.decidePointsWhenAbsent ? policy.points.settle : 'owner',
            ownerAt: Math.min(floor.askOwnerAtImpactPercent, policy.points.askOwnerAtImpactPercent),
            agentFrom: Math.max(
              floor.autoChooseAtConfidencePercent,
              policy.points.autoChooseAtConfidencePercent,
            ),
            minConfidence: Math.min(
              floor.onlyNoteConfidenceBelowPercent,
              policy.points.onlyNoteConfidenceBelowPercent,
            ),
            minImpact:
              origin === 'verify'
                ? document.size === 'risky'
                  ? 0
                  : policy.verification.onlyNoteNewFindingsBelowImpactPercent
                : Math.min(
                    floor.onlyNoteImpactBelowPercent,
                    policy.points.onlyNoteImpactBelowPercent,
                  ),
          });
          if (
            !expected ||
            expected.by !== resolution.by ||
            expected.option !== resolution.option ||
            expected.outcome !== resolution.outcome ||
            expected.effect !== resolution.effect
          )
            return `${point.id} is outside delegated authority`;
        }
        if (acceptance.kind === 'waived') {
          const bars = policy.owner.reviewDelegatedDecisionWhen;
          const due = delegatedForOwner(
            points,
            bars === undefined
              ? undefined
              : {
                  ownerAt: bars.impactAtLeastPercent,
                  agentFrom: bars.confidenceBelowPercent,
                },
          );
          if (
            commit === null ||
            policy.owner.finalAcceptance !== 'conditional-waiver' ||
            due.length > 0 ||
            acceptance.settings.path !== source ||
            acceptance.settings.commit !== commit ||
            acceptance.settings.digest !== digest ||
            acceptance.irreversible.length > 0 ||
            points.some((point) => riskReasonOf(point) !== undefined)
          )
            return 'the pinned policy requires owner acceptance';
          return undefined;
        }
      }
    }
  }
  const risky = inPercent(document).points.flatMap((point) => riskReasonOf(point) ?? []);
  if (acceptance.kind === 'waived' && risky.length > 0) {
    return `a risky plan is accepted by its owner, never under a waiver: ${risky.join('; ')}`;
  }
  const delegated = delegatedForOwner(inPercent(document).points, acceptBarsOf(document.settings));
  if (acceptance.kind === 'waived' && delegated.length > 0) {
    const ids = delegated.join(', ');
    return `the run's agents decided ${ids} for its owner, who must accept it: no bars of autonomy.accept in its settings let a waiver stand for them`;
  }
  return judgeAcceptance('plan', document, acceptedForm2Digest({ ...document, plan }));
}
