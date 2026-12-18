import { isRecord } from '@puni-monorepo/shared-checkout';
import { type } from 'arktype';
import { mergedSettings } from './merge-settings';
import { legacyOwnerPolicy, workflowPlanValues } from './plan-compatibility';
import { planSettings } from './plan-settings';
import { isCommittedSettingsFile, refuseSettings, type PuniSettingsLayer } from './settings-layer';
import {
  judgeOrder,
  settingsDirectory,
  type PuniPlanningSettingsOverlay,
} from './settings-definition';
import {
  afterSettingsFloor,
  selectedStrictness,
  settingsSnapshot,
  type PuniSettingSource,
} from './strictness-layers';
import {
  planStrictnessDefaults,
  planStrictnessSchema,
  type PuniPlanStrictnessSettings,
} from './strictness-settings';

const refuse = (problem: string): never => refuseSettings('plan', problem);
type Plan = PuniPlanStrictnessSettings;
type Overlay = PuniPlanningSettingsOverlay;
export type PuniPlanningSize = 'small' | 'normal' | 'risky';

function judgePlan(settings: Plan): void {
  const { points, owner } = settings;
  const problems = judgeOrder(
    ['points.onlyNoteImpactBelowPercent', points.onlyNoteImpactBelowPercent],
    ['points.askOwnerAtImpactPercent', points.askOwnerAtImpactPercent],
  );
  if (problems.length > 0) refuse(problems.join('; '));
  const needsBars = owner.finalAcceptance === 'conditional-waiver' && owner.decidePointsWhenAbsent;
  if (needsBars !== (owner.reviewDelegatedDecisionWhen !== undefined)) {
    refuse(
      'set owner.reviewDelegatedDecisionWhen exactly when conditional-waiver and decidePointsWhenAbsent both apply',
    );
  }
  if (
    settings.migrationCompatibility === 'preserve-legacy' &&
    owner.requireInterviewApproval &&
    !needsBars
  )
    refuse(
      'a migrated owner.requireInterviewApproval needs delegated decisions and conditional acceptance',
    );
}

function protectedPoints(points: Plan['points'], policy: Plan['points']): Plan['points'] {
  return {
    settle: policy.settle === 'owner' ? 'owner' : points.settle,
    onlyNoteImpactBelowPercent: Math.min(
      points.onlyNoteImpactBelowPercent,
      policy.onlyNoteImpactBelowPercent,
    ),
    onlyNoteConfidenceBelowPercent: Math.min(
      points.onlyNoteConfidenceBelowPercent,
      policy.onlyNoteConfidenceBelowPercent,
    ),
    askOwnerAtImpactPercent: Math.min(
      points.askOwnerAtImpactPercent,
      policy.askOwnerAtImpactPercent,
    ),
    autoChooseAtConfidencePercent: Math.max(
      points.autoChooseAtConfidencePercent,
      policy.autoChooseAtConfidencePercent,
    ),
  };
}

function riskFloor(settings: Plan): Plan {
  const strict = planStrictnessDefaults('strict');
  const rounds = settings.verification.maxDiscretionaryRoundsBySize;
  if (rounds.risky === 'unlimited')
    return refuse('a risky version 2 plan needs a finite verification limit');
  return {
    ...settings,
    points: protectedPoints(settings.points, { ...strict.points, settle: settings.points.settle }),
    stressDiscovery: {
      runForSize: {
        ...settings.stressDiscovery.runForSize,
        risky: strict.stressDiscovery.runForSize.risky,
      },
    },
    draft: {
      maxAutomaticChangePasses: Math.max(
        settings.draft.maxAutomaticChangePasses,
        strict.draft.maxAutomaticChangePasses,
      ),
    },
    interview: {
      ...settings.interview,
      stopAtPlanConfidencePercent: Math.max(
        settings.interview.stopAtPlanConfidencePercent,
        strict.interview.stopAtPlanConfidencePercent,
      ),
      maxQuestionRoundsBySize: {
        ...settings.interview.maxQuestionRoundsBySize,
        risky: Math.max(
          settings.interview.maxQuestionRoundsBySize.risky,
          strict.interview.maxQuestionRoundsBySize.risky,
        ),
      },
    },
    verification: {
      recheck: strict.verification.recheck,
      onlyNoteNewFindingsBelowImpactPercent:
        strict.verification.onlyNoteNewFindingsBelowImpactPercent,
      maxDiscretionaryRoundsBySize: {
        ...rounds,
        risky: Math.max(rounds.risky, strict.verification.maxDiscretionaryRoundsBySize.risky),
      },
    },
    scoring: strict.scoring,
  };
}

function judgeOverride(preset: Overlay, overrides: Overlay, baseline: Plan, effective: Plan): void {
  const { owner, points } = effective;
  const budget = preset['agentBudget'];
  if (isRecord(budget)) {
    for (const field of ['askOwnerAfterCalls', 'askOwnerAfterHours'] as const) {
      const limit = budget[field];
      const requested = effective.agentBudget[field];
      if (typeof limit === 'number' && typeof requested === 'number' && requested > limit)
        refuse(
          `settings-override cannot postpone agentBudget.${field} beyond the committed limit of ${String(limit)}`,
        );
    }
  }
  // An override claiming a waiver or delegation is invalid even when the file also grants it.
  const requested = overrides['owner'];
  if (
    isRecord(requested) &&
    (requested['finalAcceptance'] === 'conditional-waiver' ||
      requested['decidePointsWhenAbsent'] === true)
  ) {
    refuse('settings-override cannot grant owner.finalAcceptance or owner.decidePointsWhenAbsent');
  }
  if (baseline.owner.requireInterviewApproval && !owner.requireInterviewApproval)
    refuse('settings-override cannot remove owner.requireInterviewApproval');
  const bars = owner.reviewDelegatedDecisionWhen;
  const prior = baseline.owner.reviewDelegatedDecisionWhen;
  if (
    bars !== undefined &&
    prior !== undefined &&
    (bars.impactAtLeastPercent > prior.impactAtLeastPercent ||
      bars.confidenceBelowPercent < prior.confidenceBelowPercent)
  ) {
    refuse('settings-override cannot weaken owner.reviewDelegatedDecisionWhen');
  }
  const weakened = weakenedPoint(points, baseline.points);
  if (weakened !== undefined)
    refuse(`settings-override cannot weaken points.${weakened} reserved for owner review`);
}

function weakenedPoint(points: Plan['points'], policy: Plan['points']): string | undefined {
  const requested: Overlay = points;
  return Object.entries(protectedPoints(points, policy)).find(
    ([key, value]) => requested[key] !== value,
  )?.[0];
}

const legacyPointFields = {
  resolve: 'settle',
  ownerAt: 'askOwnerAtImpactPercent',
  agentFrom: 'autoChooseAtConfidencePercent',
  minImpact: 'onlyNoteImpactBelowPercent',
  minConfidence: 'onlyNoteConfidenceBelowPercent',
} as const;

function legacyPointValues(stress: unknown): Overlay {
  if (!isRecord(stress)) return {};
  return Object.fromEntries(
    Object.entries(legacyPointFields)
      .filter(([key]) => key in stress)
      .map(([key, path]) => [path, stress[key]]),
  );
}

function legacyPolicy(preset: Overlay): Overlay {
  const legacy = planSettings.schema(mergedSettings(planSettings.defaults, preset));
  if (legacy instanceof type.errors) return refuse(legacy.summary);
  const problems = planSettings.judgeSettings(legacy);
  if (problems.length > 0) refuse(problems.join('; '));
  const hours = legacy.autonomy?.budget?.hours;
  return {
    owner: legacyOwnerPolicy(legacy),
    points: legacyPointValues(preset['stress']),
    ...(hours === undefined ? {} : { agentBudget: { askOwnerAfterHours: hours } }),
  };
}

/** A level replaces compatibility work limits while an earlier committed owner stop still binds. */
function shorterBudgetLimits(preset: Overlay, selected: Plan['agentBudget']): Overlay {
  const budget = preset['agentBudget'];
  if (!isRecord(budget)) return {};
  const limits: Record<string, number> = {};
  for (const [field, limit] of Object.entries(selected)) {
    const committed = budget[field];
    if (typeof committed === 'number' && typeof limit === 'number' && committed <= limit)
      limits[field] = committed;
  }
  return limits;
}

/** Overrides to unversioned point settings respect each reservation in the pinned file. */
export function judgeLegacyPointOverride(preset: Overlay, overrides: Overlay): void {
  const original = legacyPointValues(preset['stress']);
  const changed = legacyPointValues(overrides['stress']);
  if (Object.keys(changed).length === 0) return;
  const policy = {
    ...planStrictnessDefaults('standard').points,
    ...legacyPointValues(planSettings.defaults.stress),
    ...original,
  };
  const key = weakenedPoint({ ...policy, ...changed }, policy);
  const legacy = Object.entries(legacyPointFields).find(([, path]) => path === key);
  if (legacy !== undefined) refuse(`settings-override cannot weaken stress.${legacy[0]}`);
}

function isHandedAway(owner: Plan['owner']): boolean {
  return owner.decidePointsWhenAbsent || owner.finalAcceptance === 'conditional-waiver';
}

export function planSettingsSnapshot(
  layer: PuniSettingsLayer,
  preset: Overlay,
  overrides: Overlay,
  size?: PuniPlanningSize,
) {
  const { commit, source } = layer;
  const isVersioned = 'schemaVersion' in preset;
  const preservesLegacy = preset['migrationCompatibility'] === 'preserve-legacy';
  const isCommitted = isCommittedSettingsFile('plan', source, commit);
  const hasExplicitLevel = 'strictness' in overrides;
  const level = selectedStrictness('plan', preset['strictness'] ?? 'standard');
  const selected = hasExplicitLevel ? selectedStrictness('plan', overrides['strictness']) : level;
  const defaults = planStrictnessDefaults(selected);
  const base = isVersioned ? preset : legacyPolicy(preset);
  const committed = settingsSnapshot('plan', planStrictnessSchema, planStrictnessDefaults(level), [
    { source: 'preset', values: base },
  ]).strictnessSettings;
  judgePlan(committed);
  if (
    committed.owner.sourceMergeGrant &&
    !(isCommitted && source === `${settingsDirectory('plan')}default.json`)
  )
    refuse('owner.sourceMergeGrant requires the committed version-2 plan/default.json');
  const ownerOverride = overrides['owner'];
  if (isRecord(ownerOverride) && 'sourceMergeGrant' in ownerOverride)
    refuse('settings-override cannot supply or edit owner.sourceMergeGrant');
  if (isHandedAway(committed.owner) && !isCommitted)
    refuse('only a committed plan settings file can delegate or waive acceptance');
  if (
    preservesLegacy &&
    (!isCommitted ||
      !['afk', 'interactive', 'lean'].some(
        (name) => source === `${settingsDirectory('plan')}${name}.json`,
      ))
  ) {
    refuse('migrationCompatibility is reserved for migrated live plan presets');
  }

  const values =
    (preservesLegacy || !isVersioned) && hasExplicitLevel
      ? {
          owner: committed.owner,
          points: isVersioned ? { settle: committed.points.settle } : base['points'],
          agentBudget: shorterBudgetLimits(base, defaults.agentBudget),
        }
      : base;
  const origin: PuniSettingSource = preservesLegacy || !isVersioned ? 'compatibility' : 'preset';
  const layerValues = { source: origin, values };
  const baseline = settingsSnapshot('plan', planStrictnessSchema, defaults, [
    layerValues,
  ]).strictnessSettings;
  const requiresCheckpoints = selected === 'strict' || level === 'strict';
  const pointPolicy =
    isCommitted && hasExplicitLevel
      ? protectedPoints(baseline.points, committed.points)
      : baseline.points;
  const checkpoints = requiresCheckpoints
    ? protectedPoints(pointPolicy, planStrictnessDefaults('strict').points)
    : pointPolicy;
  const requested = settingsSnapshot('plan', planStrictnessSchema, defaults, [
    layerValues,
    { source: 'override', values: overrides },
  ]);
  const current = requested.strictnessSettings;
  // Reject a raw edit to any protected threshold. Selecting a level keeps the stronger committed threshold.
  const proposed = isRecord(overrides['points'])
    ? { ...checkpoints, ...overrides['points'] }
    : checkpoints;
  judgeOverride(
    base,
    overrides,
    { ...baseline, points: checkpoints },
    { ...current, points: proposed },
  );
  const owner = { ...current.owner };
  if (owner.mergeReservation === 'owner') delete owner.sourceMergeGrant;
  if (requiresCheckpoints) {
    owner.finalAcceptance = 'required';
    owner.decidePointsWhenAbsent = false;
  }
  if (owner.finalAcceptance === 'required' || !owner.decidePointsWhenAbsent) {
    if (isRecord(overrides['owner']) && 'reviewDelegatedDecisionWhen' in overrides['owner'])
      refuse('remove owner.reviewDelegatedDecisionWhen when the owner checkpoint is required');
    delete owner.reviewDelegatedDecisionWhen;
  }
  const active = { ...current, owner, points: protectedPoints(current.points, checkpoints) };
  judgePlan(active);
  if (
    (!isVersioned || preservesLegacy) &&
    isHandedAway(owner) &&
    Object.keys(overrides).some((key) => key !== 'strictness')
  ) {
    refuse('settings-override cannot change an AFK preset while it delegates or waives acceptance');
  }
  const withCheckpoints = afterSettingsFloor(requested, active, 'owner policy');
  const effective =
    size === 'risky' && active.migrationCompatibility === undefined
      ? afterSettingsFloor(withCheckpoints, riskFloor(active), 'risk floor')
      : withCheckpoints;
  const workflowValues = workflowPlanValues(effective.strictnessSettings);
  const problems = planSettings.judgeSettings(workflowValues);
  if (problems.length > 0) refuse(problems.join('; '));
  return {
    ...effective,
    presetText: layer.presetText,
    ...(size === undefined ? {} : { size }),
    values: workflowValues,
  };
}
