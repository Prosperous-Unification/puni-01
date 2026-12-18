import { digestOfDraft, judgeAcceptance } from '@puni-monorepo/shared-drafting';
import {
  planStrictnessDefaults,
  pinnedPlanSettings,
  type PuniPlanningRunRepositories,
} from '@puni-monorepo/shared-planning';
import {
  routinePlanningResolution,
  delegatedForOwner,
  openPoints,
  type PuniWorkflowPoint,
} from '@puni-monorepo/shared-points';
import { type } from 'arktype';
import {
  inPercent,
  leavesOf,
  type PuniPlanForm2,
  type PuniPlanMergeDecision,
  type PuniPlanningProofs,
  type PuniPlanForm2Draft,
} from '@puni-monorepo/shared-records';
import { repositoryPathOf } from './leaf-schedule';
import { riskReasonOf } from './plan-risk';

export function form2Digest(
  plan: PuniPlanForm2Draft,
  points: readonly PuniWorkflowPoint[],
): string {
  return digestOfDraft([plan, points]);
}

/** Version 9 binds the complete settings pin, the source repository and branch, and the stamp
 * behind any personal instruction. Every version binds the goal, scope and leaf paths in the
 * approved draft. Earlier versions retain their filed digest inputs.
 */
export function acceptedForm2Digest(
  document: Pick<PuniPlanForm2, 'replaces' | 'reshaped' | 'size'> & {
    readonly mergeDecision?: PuniPlanMergeDecision | undefined;
    readonly schema?: PuniPlanForm2['schema'];
    readonly deliveryTarget?: DeliveryTarget;
    readonly settings?: object;
    readonly rounds?: PuniPlanForm2['rounds'];
    readonly proofs?: PuniPlanningProofs | undefined;
    readonly plan: PuniPlanForm2Draft;
    readonly points: readonly PuniWorkflowPoint[];
  },
): string {
  const { plan, points, replaces, reshaped, size, mergeDecision, proofs } = document;
  return digestOfDraft([
    plan,
    points,
    {
      ...(document.schema === 'puni.plan/9' && {
        schema: document.schema,
        settings: document.settings,
        deliveryTarget: document.deliveryTarget,
        instructionRound: document.rounds?.find(({ id }) => id === mergeDecision?.round) ?? null,
      }),
      replaces,
      reshaped,
      size,
      ...(mergeDecision === undefined ? {} : { mergeDecision }),
      ...(proofs === undefined ? {} : { proofs }),
    },
  ]);
}

type DeliveryTarget = Extract<
  PuniPlanForm2,
  { schema: 'puni.plan/9'; outcome: 'accepted' }
>['deliveryTarget'];
/** Repository and branch filed for builds, taken from the registered source
 * checkout and its pinned default branch. Local checkout paths never enter the plan.
 */
export function sourceDeliveryForm({
  url,
  branch,
}: Pick<PuniPlanningRunRepositories['state'], 'url' | 'branch'>) {
  return {
    schema: 'puni.plan/9',
    deliveryTarget: { repository: url.replace(/^https:\/\/github\.com\//u, ''), branch },
  } as const;
}

type AuthorityInputs = Pick<PuniPlanForm2, 'schema' | 'rounds' | 'settings' | 'size'> & {
  readonly plan: PuniPlanForm2Draft;
  readonly mergeDecision?: PuniPlanMergeDecision;
  readonly deliveryTarget?: DeliveryTarget;
};

/** Derives merge permission from the evidence supported by the filed version. At the build
 * boundary committedPreset reads the original blob independently of the filed snapshot.
 * The planning run receives that blob in its settings pin directly from the planning service.
 */
export function mergeAuthorityOf(
  document: AuthorityInputs,
  committedPreset?: (commit: string, path: string) => string | undefined,
): { mayMerge: boolean; source: string } | { problem: string } {
  const { schema, mergeDecision, plan } = document;
  if (schema !== 'puni.plan/8' && schema !== 'puni.plan/9')
    return { mayMerge: plan.mayMerge, source: 'filed plan' };
  if (mergeDecision !== undefined) {
    const stamp = document.rounds.find(({ id }) => id === mergeDecision.round);
    if (
      stamp?.actor.kind !== 'person' ||
      stamp.made.kind !== 'handedOut' ||
      !['ask', 'feel', 'review'].includes(stamp.node)
    )
      return { problem: 'merge authority needs a personal owner reply' };
  }
  const personal = {
    mayMerge: mergeDecision?.by === 'puni',
    source:
      mergeDecision === undefined ? 'owner fallback' : 'personal reply ' + mergeDecision.round,
  };
  if (schema === 'puni.plan/8') return personal;
  const pin = pinnedPlanSettings(document.settings);
  if (!pin.settings) return { problem: pin.problem };
  const {
    commit,
    source,
    presetText,
    strictnessSettings: { owner },
  } = pin.settings;
  const grant = owner.sourceMergeGrant;
  if (grant && (!commit || (committedPreset && committedPreset(commit, source) !== presetText)))
    return { problem: 'the committed plan preset does not substantiate the source merge grant' };
  if (owner.mergeReservation === 'owner')
    return { mayMerge: false, source: 'pinned merge reservation' };
  if (mergeDecision || !grant) return personal;
  const leaves = leavesOf(plan.workItems);
  const isEligible =
    document.size !== 'risky' &&
    document.deliveryTarget?.repository === grant.repository &&
    document.deliveryTarget.branch === grant.target &&
    leaves.length > 0 &&
    leaves.every(
      ({ delivery, touches }) =>
        delivery === 'pr' &&
        touches.length > 0 &&
        touches.every((path) => 'path' in repositoryPathOf(path)),
    );
  return isEligible
    ? { mayMerge: true, source: grant.ownerDecisionRef }
    : { mayMerge: false, source: 'outside the standing grant' };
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
 * Checks the acceptance evidence under the rules of the filed version. Version 8 requires a
 * personal reply for a recorded merge decision. Version 9 also permits a scoped grant from
 * the pinned preset. Build readers supply committedPreset to verify the grant at its source.
 * Both versions bind the derived permission to the accepted draft through its digest.
 * Risky plans require owner acceptance. A waiver for delegated decisions must meet the
 * thresholds in the filed settings.
 */
export function judgeForm2Acceptance(
  document: PuniPlanForm2,
  committedPreset?: (commit: string, path: string) => string | undefined,
): string | undefined {
  if (document.outcome !== 'accepted') return `it is ${document.outcome}`;
  const { plan, points, acceptance } = document;
  const open = openPoints(points, digestOfDraft(plan)).map(({ id }) => id);
  if (open.length > 0) return `these points are not resolved and done: ${open.join(', ')}`;
  if (document.schema === 'puni.plan/8' || document.schema === 'puni.plan/9') {
    const { acceptedDigest } = document;
    const authority = mergeAuthorityOf(document, committedPreset);
    if ('problem' in authority) return authority.problem;
    if (plan.mayMerge !== authority.mayMerge)
      return document.schema === 'puni.plan/8'
        ? 'merge authority differs from the owner decision'
        : 'the filed merge authority differs from ' + authority.source;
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
