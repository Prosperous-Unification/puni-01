import { togetherStage } from './together-state';
import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import { planStrictnessDefaults, type PuniPlanSettings } from '@puni-monorepo/shared-planning';
import { requireKept } from './closing';
import {
  planRunDraftDigest,
  designDigest,
  isDelegated,
  isBudgetSpent,
  type PuniPlanStageReason,
  criteriaOf,
  planRunRevision,
  type PuniPlanRunState,
} from './plan-run';
import { type PuniPlanForm2Draft, workItemsForProof } from '@puni-monorepo/shared-records';
import { riskReasonOf } from '@puni-monorepo/shared-plan';
import {
  rankedPoints,
  relationsOf,
  mayRedo,
  openPoints,
  delegatedForOwner,
  needsOwner,
  ownerDecisionReason,
  routinePlanningResolution,
  settledPoints,
  type PuniPercent,
  type PuniWorkflowPoint,
  planConfidence,
} from '@puni-monorepo/shared-points';

/** Determines the interview, design and stress checkpoints for each plan size. */
export const planSizes = {
  small: { askRounds: 1, draftsFullDesign: false, isStressTested: false, approvesDesign: false },
  normal: { askRounds: 3, draftsFullDesign: true, isStressTested: true, approvesDesign: false },
  risky: { askRounds: 3, draftsFullDesign: true, isStressTested: true, approvesDesign: true },
} as const;
/** The plan classes that select review checkpoints and verification limits. */
export type PuniPlanSize = keyof typeof planSizes;

const wantedConfidence: PuniPercent = 80;

/** Only interview and discovery settings vary the size-specific checkpoints. */
export interface PuniPlanSizeSettings {
  readonly ask?: PuniPlanSettings['ask'];
  readonly stress: Pick<PuniPlanSettings['stress'], 'bySize'>;
}

export const askRoundsOf = (size: PuniPlanSize, settings: PuniPlanSizeSettings): number =>
  settings.ask?.rounds?.[size] ?? planSizes[size].askRounds;

const isStressTested = (size: PuniPlanSize, settings: PuniPlanSizeSettings): boolean =>
  settings.stress.bySize?.[size] ?? planSizes[size].isStressTested;

export function sizeOf(
  points: readonly PuniWorkflowPoint[],
  ownerAt: number,
  chosen: PuniPlanSize | undefined,
): PuniPlanSize {
  if (points.some((point) => riskReasonOf(point) !== undefined)) return 'risky';
  return chosen ?? (points.every(({ impact = 0 }) => impact < ownerAt) ? 'small' : 'normal');
}

function asksAgain(
  points: readonly PuniWorkflowPoint[],
  asked: number,
  size: PuniPlanSize,
  settings: PuniPlanSizeSettings,
): boolean {
  return (
    points.some(needsOwner) &&
    asked < askRoundsOf(size, settings) &&
    planConfidence(points) < (settings.ask?.confidence ?? wantedConfidence)
  );
}

/** A migrated preset retains its historical route until the owner selects a level. */
export const policyOf = (state: Partial<Pick<PuniPlanRunState, 'settings'>>) => {
  const policy = state.settings?.strictnessSettings;
  return policy?.migrationCompatibility === undefined ? policy : undefined;
};

export const sizeNow = (state: PuniPlanRunState): PuniPlanSize =>
  sizeOf(
    state.points,
    policyOf(state)?.sizing.normalAtImpactPercent ??
      requireKept(state.settings, 'settings').values.stress.ownerAt,
    state.chosenSize,
  );

const strict = planStrictnessDefaults('strict');
export function valuesOf(state: PuniPlanRunState): PuniPlanSettings {
  const values = requireKept(state.settings, 'settings').values;
  const policy = policyOf(state);
  if (policy === undefined) return values;
  const risky = sizeNow(state) === 'risky';
  const stress = values.stress;
  return {
    ...values,
    ...(policy.owner.requireInterviewApproval ? { together: true } : {}),
    ...(risky
      ? {
          ask: {
            confidence: Math.max(
              values.ask?.confidence ?? 0,
              strict.interview.stopAtPlanConfidencePercent,
            ),
            rounds: {
              ...values.ask?.rounds,
              risky: Math.max(
                values.ask?.rounds?.risky ?? 0,
                strict.interview.maxQuestionRoundsBySize.risky,
              ),
            },
          },
          stress: {
            ...stress,
            minImpact: Math.min(stress.minImpact, strict.points.onlyNoteImpactBelowPercent),
            minConfidence: Math.min(
              stress.minConfidence ?? 0,
              strict.points.onlyNoteConfidenceBelowPercent,
            ),
            ownerAt: Math.min(stress.ownerAt, strict.points.askOwnerAtImpactPercent),
            agentFrom: Math.max(stress.agentFrom, strict.points.autoChooseAtConfidencePercent),
            rounds: Math.max(stress.rounds, strict.draft.maxAutomaticChangePasses),
            bySize: { ...stress.bySize, risky: true },
          },
        }
      : {}),
  };
}

/** The cap is cumulative across size changes. A verifier at the cap may still check required claims. */
export function discoveryLimit(state: PuniPlanRunState): number {
  const size = sizeNow(state);
  const cap = policyOf(state)?.verification.maxDiscretionaryRoundsBySize[size];
  if (typeof cap !== 'number') return Infinity;
  return size === 'risky'
    ? Math.max(cap, strict.verification.maxDiscretionaryRoundsBySize.risky)
    : cap;
}

export function requiresOwnerDecision(point: PuniWorkflowPoint, state: PuniPlanRunState): boolean {
  const policy = policyOf(state);
  return (
    riskReasonOf(point) !== undefined ||
    point.reopened !== undefined ||
    (policy !== undefined &&
      (ownerDecisionReason(point, state.points) !== undefined ||
        (point.impact ?? 100) >= valuesOf(state).stress.ownerAt))
  );
}

export function settledPlanPoints(
  points: readonly PuniWorkflowPoint[],
  state: PuniPlanRunState,
): readonly PuniWorkflowPoint[] {
  const policy = policyOf(state);
  if (policy !== undefined) {
    const scoredState = { ...state, points };
    const bars = valuesOf(scoredState).stress;
    return points.map((point) => {
      if (point.resolution !== undefined || riskReasonOf(point) !== undefined) return point;
      const fromVerifier = state.verifierFindings?.includes(point.id) === true;
      const minImpact = fromVerifier
        ? sizeNow(scoredState) === 'risky'
          ? strict.verification.onlyNoteNewFindingsBelowImpactPercent
          : policy.verification.onlyNoteNewFindingsBelowImpactPercent
        : bars.minImpact;
      const resolution = routinePlanningResolution(point, points, {
        ...bars,
        minImpact,
        resolve:
          policy.owner.decidePointsWhenAbsent &&
          (!policy.owner.requireInterviewApproval || state.approval !== undefined)
            ? bars.resolve
            : 'owner',
      });
      if (resolution === undefined) return point;
      return {
        ...point,
        resolution: { ...resolution, round: `S${String(state.rounds.length + 1)}` },
      };
    });
  }
  return settledPoints(points, valuesOf(state).stress);
}

export function unusedSettingProblem({ stress }: PuniPlanSettings): string | undefined {
  const named = (['enabled', 'runs'] as const).find((key) => stress[key] !== undefined);
  return named === undefined
    ? undefined
    : `the setting stress.${named} is not used by plan; take it out of the settings`;
}

function decisionEvidence(state: PuniPlanRunState, point: PuniWorkflowPoint) {
  const { id, title, kind, criteria, evidence, options } = point;
  const relations = relationsOf(point);
  const dependencies = relations.map(({ to }) => {
    const target = state.points.find((one) => one.id === to);
    return [
      target?.evidence,
      target?.options,
      target?.resolution,
      target?.verification?.holds === false,
    ];
  });
  return {
    id,
    title: title.trim(),
    kind,
    criteria,
    evidence: evidence.map((line) => line.trim()),
    options,
    relations,
    dependencies,
    criteriaDefinitions: criteriaOf(state),
    revision: planRunRevision,
    goal: state.proposal?.goal ?? state.puniInputs['goal'],
    facts: state.facts,
    commit: state.commit,
  };
}

function scoreIdentity(state: PuniPlanRunState, point: PuniWorkflowPoint): string {
  const policy = policyOf(state);
  const related = state.proposal?.workItems.filter(({ traces }) =>
    traces.some((trace) => trace.kind === 'point' && trace.id === point.id),
  );
  return digestOfDraft([
    decisionEvidence(state, point),
    related ?? [],
    [
      ...(state.proposal?.design.components ?? []),
      ...(state.proposal?.design.requirements ?? []),
    ].filter((part) => part.points?.includes(point.id)),
    valuesOf(state).stress,
    policy?.agentProfiles.score,
  ]);
}

export function pointsToScore(state: PuniPlanRunState): readonly PuniWorkflowPoint[] {
  const policy = policyOf(state);
  const stale = state.points.filter(
    (point) =>
      point.impact === undefined ||
      (policy !== undefined && state.scoreIdentities?.[point.id] !== scoreIdentity(state, point)),
  );
  const reuse = policy?.scoring.reuseUnchangedPoints !== false && sizeNow(state) !== 'risky';
  return policy !== undefined && !reuse && stale.length > 0 ? state.points : stale;
}

export const scoreIdentitiesOf = (state: PuniPlanRunState) =>
  Object.fromEntries(state.points.map((point) => [point.id, scoreIdentity(state, point)]));

function interviewStage(state: PuniPlanRunState) {
  if (!policyOf(state)?.owner.requireInterviewApproval) return togetherStage(state);
  const settings = requireKept(state.settings, 'settings');
  return togetherStage({ ...state, settings: { ...settings, values: valuesOf(state) } });
}

/** The owner's last word at review sent the draft back: a spent budget still drafts what they decided. */
const isSentBack = ({ reviews }: PuniPlanRunState): boolean => reviews.at(-1)?.verdict === 'revise';

export function nextStage(state: PuniPlanRunState): PuniPlanStageReason {
  const { points, proposal, passes } = state;
  const size = sizeNow(state);
  if (pointsToScore(state).length > 0) return 'unscored-points';
  const together = interviewStage(state);
  if (together !== undefined) return together;
  const policy = policyOf(state);
  if (
    policy !== undefined &&
    (points.some(needsOwner) ||
      state.needsMergeDecision ||
      (!policy.owner.decidePointsWhenAbsent &&
        state.mergeDecision === undefined &&
        !state.asked &&
        state.approval === undefined))
  )
    return 'owner-has-points';
  const delegated = isDelegated(state);
  if (delegated && points.some(needsOwner)) return 'delegated-points';
  const values = valuesOf(state);
  if (!delegated && asksAgain(points, state.asked ?? 0, size, values)) return 'owner-has-points';
  if (proposal === undefined) return 'no-draft';
  const approvesDesign = planSizes[size].approvesDesign && !delegated;
  if (approvesDesign && state.approvedDesign?.digest !== designDigest(proposal)) {
    return 'design-not-approved';
  }
  if (proposal.workItems.length === 0) return 'tasks-not-drafted';
  const lastDraft = state.rounds.findLastIndex(({ node }) => node === 'draft') + 1;
  const ownerChangeIsDue = points.some(
    ({ resolution }) =>
      resolution?.by === 'owner' &&
      resolution.effect === 'change' &&
      Number(resolution.round?.slice(1)) > lastDraft,
  );
  if (policy && ownerChangeIsDue) return 'changes-to-make';
  const redo = mayRedo({ points, passes }, planRunDraftDigest(state), values.stress.rounds);
  if (isBudgetSpent(state) && !(redo && isSentBack(state))) return 'owner-accepts';
  if (redo) return 'changes-to-make';
  if (
    isStressTested(size, values) &&
    (state.stressed !== true ||
      (policy !== undefined && size === 'risky' && state.stressedSize !== size)) &&
    !(size !== 'risky' && state.budgetStop?.task === 'stress')
  )
    return 'not-stress-tested';
  const isWaived =
    (policy === undefined
      ? values.acceptance === 'waived'
      : policy.owner.finalAcceptance === 'conditional-waiver') &&
    size !== 'risky' &&
    delegatedForOwner(
      points,
      policy?.owner.reviewDelegatedDecisionWhen === undefined
        ? values.autonomy?.accept
        : {
            ownerAt: policy.owner.reviewDelegatedDecisionWhen.impactAtLeastPercent,
            agentFrom: policy.owner.reviewDelegatedDecisionWhen.confidenceBelowPercent,
          },
    ).length === 0;
  return isWaived && openPoints(points, planRunDraftDigest(state)).length === 0
    ? 'waived'
    : 'owner-accepts';
}
/**
 * An applied claim may name a work item as "workItem:010". Only an exact, unique anchor
 * permits carrying a positive check across drafts. Global design, incoming and outgoing
 * dependencies, policy and the selected answer remain part of that check.
 */
function pointSubject(state: PuniPlanRunState, point: PuniWorkflowPoint, anchor?: string) {
  const draft = state.proposal;
  if (!draft) return undefined;
  const { workItems, ...global } = draft;
  const items = workItemsForProof(workItems, point.id, anchor);
  return items === undefined ? draft : { global, items };
}

export function proofIdentity(state: PuniPlanRunState, point: PuniWorkflowPoint): string {
  const policy = policyOf(state);
  const anchor =
    sizeNow(state) !== 'risky' && policy?.verification.recheck === 'changed-evidence'
      ? state.proofAnchors?.[point.id]
      : undefined;
  return digestOfDraft([
    decisionEvidence(state, point),
    point.resolution,
    point.impact,
    point.confidence,
    anchor,
    pointSubject(state, point, anchor),
    policy?.verification,
    policy?.agentProfiles.verify,
  ]);
}

export function verificationOf(state: PuniPlanRunState, point: PuniWorkflowPoint) {
  const anchor = state.proofAnchors?.[point.id];
  return {
    identity: proofIdentity(state, point),
    draft: planRunDraftDigest(state),
    round: `S${String(state.rounds.length + 1)}`,
    ...(anchor === undefined ? {} : { anchor }),
  };
}

export function ownerQuestions(state: PuniPlanRunState, questions: readonly PuniWorkflowPoint[]) {
  const size = sizeNow(state);
  return {
    size,
    confidence: planConfidence(state.points),
    round: (state.asked ?? 0) + 1,
    rounds: askRoundsOf(size, valuesOf(state)),
    ...(state.needsMergeDecision ||
    (state.mergeDecision === undefined && !state.asked && state.approval === undefined)
      ? {
          mergeAuthority: {
            requiredBy: 'implementation',
            goal: state.proposal?.goal ?? state.puniInputs['goal'],
            scope: state.proposal?.scope,
            default: 'person',
          },
        }
      : {}),
    ...(size === 'risky' &&
    state.proposal !== undefined &&
    state.approvedDesign?.digest !== designDigest(state.proposal)
      ? {
          designApproval: {
            design: state.proposal.design,
            digest: designDigest(state.proposal),
            requiredBy: 'task drafting',
          },
        }
      : {}),
    needsYou:
      policyOf(state) === undefined
        ? questions
        : rankedPoints(state.points.filter(needsOwner)).map((point) => ({
            ...point,
            requiredBy: 'implementation',
          })),
    resolved: rankedPoints(state.points.filter((point) => !needsOwner(point))),
  };
}

export function isDesignOnly(state: PuniPlanRunState): boolean {
  const { proposal } = state;
  if (!planSizes[sizeNow(state)].approvesDesign || isDelegated(state)) return false;
  if (proposal === undefined) return true;
  return proposal.workItems.length === 0 && state.approvedDesign?.digest !== designDigest(proposal);
}

export function needsNewMergeDecision(state: PuniPlanRunState, draft: PuniPlanForm2Draft): boolean {
  const previous = state.proposal;
  if (state.mergeDecision?.by !== 'puni') return false;
  if (previous === undefined) return draft.goal !== state.puniInputs['goal'];
  const scopeDigest = (plan: PuniPlanForm2Draft) => {
    const paths = previous.workItems.length
      ? plan.workItems.flatMap(({ touches, delivery }) =>
          touches.map((path) => [delivery, path].join(':')),
        )
      : [];
    return digestOfDraft([plan.goal, plan.scope, [...new Set(paths)].sort()]);
  };
  return scopeDigest(previous) !== scopeDigest(draft);
}

export const subjectOf = (state: PuniPlanRunState) => ({
  goal: state.puniInputs['goal'],
  facts: state.facts ?? [],
  ...(state.proposal === undefined ? {} : { draft: state.proposal }),
});
