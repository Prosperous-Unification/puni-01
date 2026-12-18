import { describe, expect, test } from 'bun:test';
import { deepStrictEqual, ok, throws } from 'node:assert/strict';
import { createMemoryHost } from '@puni-monorepo/shared-testing';
import { pinnedPlanSettings } from './pinned-plan-settings';
import { planSettings } from './plan-settings';
import { createPlanningSettings } from './planning-settings.resource';
import { settingsExplanation } from './settings-report';

const defaultFile = 'nav/settings/plan/default.json';
const grant = {
  repository: 'Prosperous-Unification/puni-01',
  target: 'main',
  scope: 'routine-source-delivery',
  ownerDecisionRef: 'nav/decisions/source-delivery.md#owner-instruction',
};

function presetPolicy(presetText: string, source = defaultFile) {
  const root = '/records';
  const committed = { [source]: presetText };
  const git = createMemoryHost({}, { repositories: { [root]: { committed } } }).services.git();
  const head = git.readFullHead(root);
  ok('text' in head);
  const resolver = createPlanningSettings({ git });
  const revision = { root, commit: head.text };
  return {
    pin: (set?: string) =>
      resolver.resolve({ ...revision, definition: planSettings, settings: source, set }),
    report: (set?: string) =>
      settingsExplanation(resolver, {
        ...revision,
        settings: source,
        workflow: 'plan',
        size: 'normal',
        compare: false,
        scenario: 'example',
        legacyPreset: () => ({}),
        set,
      }),
  };
}

// Captured with the version-2 reader at 9e1215e6. Keep this input independent of current defaults.
const historicalDefaults = {
  schemaVersion: 2,
  strictness: 'standard',
  owner: {
    finalAcceptance: 'required',
    decidePointsWhenAbsent: false,
    requireInterviewApproval: false,
  },
  sizing: { normalAtImpactPercent: 70 },
  points: {
    settle: 'mixed',
    onlyNoteImpactBelowPercent: 30,
    onlyNoteConfidenceBelowPercent: 0,
    askOwnerAtImpactPercent: 70,
    autoChooseAtConfidencePercent: 70,
  },
  interview: {
    stopAtPlanConfidencePercent: 80,
    maxQuestionRoundsBySize: { small: 1, normal: 3, risky: 3 },
  },
  stressDiscovery: { runForSize: { small: false, normal: true, risky: true } },
  draft: { maxAutomaticChangePasses: 2 },
  verification: {
    maxDiscretionaryRoundsBySize: { small: 2, normal: 3, risky: 4 },
    onlyNoteNewFindingsBelowImpactPercent: 30,
    recheck: 'changed-evidence',
  },
  scoring: { reuseUnchangedPoints: true },
  agentBudget: { askOwnerAfterCalls: 22, askOwnerAfterHours: 4 },
  ownerReview: {
    dropNewUntracedPoints: { afterCompletedReviews: 3, impactBelowPercent: 80 },
    maxRoundsBeforeDeciding: 8,
  },
  agentProfiles: { score: 'score-medium', verify: 'verify-medium' },
  leaf: { maxDays: 2 },
  publish: { retries: 5 },
} as const;
const historicalPin = {
  source: 'nav/settings/plan/default.json',
  commit: '1111111111111111111111111111111111111111',
  digest: '62fb599bb7186469d46683507087587d26f8b52bbdd28c26cae8618995233b52',
  presetText: '{"schemaVersion":2,"strictness":"standard"}',
  overrides: {},
  provenance: {
    schemaVersion: 'preset',
    strictness: 'preset',
    'owner.finalAcceptance': 'default',
    'owner.decidePointsWhenAbsent': 'default',
    'owner.requireInterviewApproval': 'default',
    'sizing.normalAtImpactPercent': 'default',
    'points.settle': 'default',
    'points.onlyNoteImpactBelowPercent': 'default',
    'points.onlyNoteConfidenceBelowPercent': 'default',
    'points.askOwnerAtImpactPercent': 'default',
    'points.autoChooseAtConfidencePercent': 'default',
    'interview.stopAtPlanConfidencePercent': 'default',
    'interview.maxQuestionRoundsBySize.small': 'default',
    'interview.maxQuestionRoundsBySize.normal': 'default',
    'interview.maxQuestionRoundsBySize.risky': 'default',
    'stressDiscovery.runForSize.small': 'default',
    'stressDiscovery.runForSize.normal': 'default',
    'stressDiscovery.runForSize.risky': 'default',
    'draft.maxAutomaticChangePasses': 'default',
    'verification.maxDiscretionaryRoundsBySize.small': 'default',
    'verification.maxDiscretionaryRoundsBySize.normal': 'default',
    'verification.maxDiscretionaryRoundsBySize.risky': 'default',
    'verification.onlyNoteNewFindingsBelowImpactPercent': 'default',
    'verification.recheck': 'default',
    'scoring.reuseUnchangedPoints': 'default',
    'agentBudget.askOwnerAfterCalls': 'default',
    'agentBudget.askOwnerAfterHours': 'default',
    'ownerReview.dropNewUntracedPoints.afterCompletedReviews': 'default',
    'ownerReview.dropNewUntracedPoints.impactBelowPercent': 'default',
    'ownerReview.maxRoundsBeforeDeciding': 'default',
    'agentProfiles.score': 'default',
    'agentProfiles.verify': 'default',
    'leaf.maxDays': 'default',
    'publish.retries': 'default',
  },
  values: {
    acceptance: 'owner',
    stress: {
      resolve: 'mixed',
      rounds: 2,
      minImpact: 30,
      minConfidence: 0,
      ownerAt: 70,
      agentFrom: 70,
      bySize: { small: false, normal: true, risky: true },
    },
    ask: { confidence: 80, rounds: { small: 1, normal: 3, risky: 3 } },
    review: { lowImpactPointsAfter: 3, lowImpactBelow: 80, maxReviews: 8 },
    leaf: { maxDays: 2 },
    publish: { retries: 5 },
  },
  defaults: historicalDefaults,
  strictnessSettings: historicalDefaults,
} as const;

describe('[p10] Standing source merge grant', () => {
  test('Historical pin reconstruction', () => {
    expect(pinnedPlanSettings(historicalPin)).toEqual({ settings: historicalPin });
    const report = presetPolicy(historicalPin.presetText).report();
    expect(report.digest).toBe(historicalPin.digest);
    expect(report.checkpoints.join(' ')).toContain('No standing grant');
  });

  test('Committed grant and restrictive override', () => {
    const preset = { schemaVersion: 2, owner: { sourceMergeGrant: grant } };
    const committedPolicy = presetPolicy(JSON.stringify(preset));
    const pin = committedPolicy.pin();
    deepStrictEqual(pinnedPlanSettings(pin), { settings: pin });
    const report = committedPolicy.report();
    expect(report).toMatchObject({ source: defaultFile, commit: pin.commit, digest: pin.digest });
    for (const [field, value] of Object.entries(grant))
      expect(
        report.rows.find((row) => row.path === 'owner.sourceMergeGrant.' + field),
      ).toMatchObject({ value, source: 'preset' });
    const checkpoint = report.checkpoints.find((text) => text.includes(grant.ownerDecisionRef));
    expect(checkpoint).toContain('within the accepted scope');
    expect(checkpoint).toContain('independent verification');
    const hold = JSON.stringify({ owner: { mergeReservation: 'owner' } });
    expect(committedPolicy.report(hold).checkpoints.join(' ')).toContain('reserved');
    const reserved = committedPolicy.pin(hold);
    expect(reserved.strictnessSettings?.owner).not.toHaveProperty('sourceMergeGrant');
    deepStrictEqual(pinnedPlanSettings(reserved), { settings: reserved });
    const provenance = { ...pin.provenance };
    delete provenance['owner.sourceMergeGrant.ownerDecisionRef'];
    expect(pinnedPlanSettings({ ...pin, provenance })).toHaveProperty('problem');
    expect(pinnedPlanSettings({ ...pin, commit: null, source: 'default' })).toHaveProperty(
      'problem',
    );
    throws(
      () => committedPolicy.pin(JSON.stringify({ owner: { sourceMergeGrant: grant } })),
      /override/u,
    );
    throws(
      () => presetPolicy(JSON.stringify(preset), 'nav/settings/plan/other.json').pin(),
      /default.json/u,
    );
    for (const patch of [
      { repository: 'elsewhere' },
      { target: 'topic' },
      { scope: 'release' },
      { ownerDecisionRef: 'nav/decisions/source-delivery.md' },
      { ownerDecisionRef: '../decision.md#owner' },
      { ownerDecisionRef: ' ' },
      { ownerDecisionRef: undefined },
    ])
      throws(
        () =>
          presetPolicy(
            JSON.stringify({ ...preset, owner: { sourceMergeGrant: { ...grant, ...patch } } }),
          ).pin(),
        /sourceMergeGrant/u,
      );
  });
});
