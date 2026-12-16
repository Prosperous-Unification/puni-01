import type { PuniPlanSettings } from './plan-settings';
import type { PuniPlanStrictnessSettings } from './strictness-settings';

/** Pin authority from unversioned settings independently of the selected level. */
export function legacyOwnerPolicy({
  acceptance,
  autonomy,
  together,
}: PuniPlanSettings): PuniPlanStrictnessSettings['owner'] {
  const bars = autonomy?.accept;
  return {
    finalAcceptance: acceptance === 'owner' ? 'required' : 'conditional-waiver',
    decidePointsWhenAbsent: autonomy?.mode === 'delegate',
    requireInterviewApproval: together === true,
    ...(bars === undefined
      ? {}
      : {
          reviewDelegatedDecisionWhen: {
            impactAtLeastPercent: bars.ownerAt,
            confidenceBelowPercent: bars.agentFrom,
          },
        }),
  };
}

/** Existing routing understands AFK only. A level-enabled snapshot reserves its new authority for a consumer that implements guarded routine decisions. */
export function workflowPlanValues(settings: PuniPlanStrictnessSettings): PuniPlanSettings {
  const { owner, points, draft, interview, leaf, publish, ownerReview, stressDiscovery } = settings;
  const preservesLegacy = settings.migrationCompatibility === 'preserve-legacy';
  const { reviewDelegatedDecisionWhen: bars } = owner;
  const hours = settings.agentBudget.askOwnerAfterHours;
  return {
    acceptance:
      preservesLegacy && owner.finalAcceptance === 'conditional-waiver' ? 'waived' : 'owner',
    ...(preservesLegacy && owner.decidePointsWhenAbsent
      ? {
          autonomy: {
            mode: 'delegate',
            ...(hours === 'unlimited' ? {} : { budget: { hours } }),
            ...(bars === undefined
              ? {}
              : {
                  accept: {
                    ownerAt: bars.impactAtLeastPercent,
                    agentFrom: bars.confidenceBelowPercent,
                  },
                }),
          },
          ...(owner.requireInterviewApproval ? { together: true } : {}),
        }
      : {}),
    stress: {
      resolve: points.settle,
      rounds: draft.maxAutomaticChangePasses,
      minImpact: points.onlyNoteImpactBelowPercent,
      minConfidence: points.onlyNoteConfidenceBelowPercent,
      ownerAt: points.askOwnerAtImpactPercent,
      agentFrom: points.autoChooseAtConfidencePercent,
      bySize: stressDiscovery.runForSize,
    },
    ask: {
      confidence: interview.stopAtPlanConfidencePercent,
      rounds: interview.maxQuestionRoundsBySize,
    },
    review: {
      lowImpactPointsAfter: ownerReview.dropNewUntracedPoints.afterCompletedReviews,
      lowImpactBelow: ownerReview.dropNewUntracedPoints.impactBelowPercent,
      maxReviews: ownerReview.maxRoundsBeforeDeciding,
    },
    leaf,
    publish,
  };
}
