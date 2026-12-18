/** Operational tradeoffs complement each member's schema annotation, which gives its unit and boundary. */
const tradeoffs: Readonly<Record<string, string>> = {
  schemaVersion: 'Selects the reader. No agent call.',
  strictness: 'Selects defaults. See each effective member for the work it changes.',
  migrationCompatibility: 'Preserves legacy dispatch and risk routing.',
  'owner.sourceMergeGrant.repository': 'A different repository needs separate merge authority.',
  'owner.sourceMergeGrant.target': 'A different branch needs separate merge authority.',
  'owner.sourceMergeGrant.scope': 'The accepted work must fit this scope before delivery.',
  'owner.sourceMergeGrant.ownerDecisionRef':
    'The preset cites the owner decision that supplies authority.',
  'owner.mergeReservation': 'The checked pull request waits for the owner to merge.',
  'owner.finalAcceptance': 'Required adds personal acceptance of the verified draft.',
  'owner.decidePointsWhenAbsent': 'Disabling delegation can add an owner ticket.',
  'owner.requireInterviewApproval': 'Enabling adds personal approval before drafting.',
  'owner.reviewDelegatedDecisionWhen.impactAtLeastPercent':
    'Lower includes more delegated decisions in final review.',
  'owner.reviewDelegatedDecisionWhen.confidenceBelowPercent':
    'Higher includes more delegated decisions in final review.',
  'sizing.normalAtImpactPercent': 'Lower can move a small plan into normal discovery.',
  'points.settle': 'Owner settlement reserves substantive choices.',
  'points.onlyNoteImpactBelowPercent': 'Lower keeps more findings open for resolution.',
  'points.onlyNoteConfidenceBelowPercent':
    'Lower retains more uncertain findings below owner impact.',
  'points.askOwnerAtImpactPercent': 'Lower sends more points to the owner.',
  'points.autoChooseAtConfidencePercent':
    'Higher needs stronger support to settle a point automatically.',
  'interview.stopAtPlanConfidencePercent': 'Higher can extend the interview.',
  'interview.maxQuestionRoundsBySize': 'Higher permits more question rounds.',
  'stressDiscovery.runForSize': 'Enabled adds one independent discovery ticket.',
  'draft.maxAutomaticChangePasses': 'Higher permits more change-bearing drafts and checks.',
  'verification.maxDiscretionaryRoundsBySize': 'Higher permits more optional verifier calls.',
  'verification.onlyNoteNewFindingsBelowImpactPercent': 'Lower retains more findings for action.',
  'verification.recheck': 'Full-draft rechecks can add calls even with unchanged evidence.',
  'scoring.reuseUnchangedPoints': 'Disabling reuse can repeat scoring calls.',
  'agentBudget.askOwnerAfterCalls': 'Lower brings the next budget stop forward.',
  'agentBudget.askOwnerAfterHours': 'Lower brings the elapsed-time stop forward.',
  'ownerReview.dropNewUntracedPoints.afterCompletedReviews':
    'Higher retains incidental findings for more rounds.',
  'ownerReview.dropNewUntracedPoints.impactBelowPercent': 'Lower retains more late findings.',
  'ownerReview.maxRoundsBeforeDeciding': 'Higher permits more optional owner revisions.',
  'agentProfiles.score': 'The selected scoring model and effort determine per-attempt cost.',
  'agentProfiles.verify': 'The selected verifier model and effort determine per-attempt cost.',
  'leaf.maxDays': 'Lower requires finer work items and can add drafting work.',
  'publish.retries': 'Higher permits additional publication attempts after a remote move.',
  'leaves.runAtOnce': 'Higher permits more simultaneous workers.',
  'finalReview.maxDiscoveryRounds': 'Higher permits more independent discovery rounds.',
};

export function settingCost(path: string) {
  return tradeoffs[path.replace(/\.(?:small|normal|risky)$/u, '')];
}

const steps: Readonly<Record<string, readonly string[]>> = {
  owner: ['ask', 'feel', 'review'],
  points: ['score', 'ask'],
  sizing: ['score'],
  interview: ['ask'],
  stressDiscovery: ['stress'],
  draft: ['draft'],
  verification: ['verify'],
  scoring: ['score'],
  agentBudget: ['agent dispatch'],
  ownerReview: ['review'],
  agentProfiles: ['agent dispatch'],
  leaf: ['draft'],
  publish: ['publish'],
  leaves: ['leaf build'],
  finalReview: ['final review'],
};

export function workflowSteps(path: string) {
  if (path.startsWith('owner.sourceMergeGrant.') || path === 'owner.mergeReservation')
    return ['source delivery'];
  if (path.startsWith('agentProfiles.')) return [path.slice('agentProfiles.'.length)];
  return steps[path.split('.')[0] ?? path] ?? ['settings resolution'];
}
