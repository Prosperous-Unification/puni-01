import { isRecord } from '@puni-monorepo/shared-checkout';
import { planSettings } from './plan-settings';
import {
  buildStrictnessSchema,
  planStrictnessSchema,
  type PuniStrictness,
} from './strictness-settings';
import type { PuniPlanningSettingsResolver } from './contract';
import { type } from 'arktype';
import { settingCost, workflowSteps } from './settings-cost';
import { refuseCall } from '@puni-monorepo/shared-service';

const sizes = ['small', 'normal', 'risky'] as const;
export const strictnessLevels = ['light', 'standard', 'strict'] as const;
type Workflow = 'plan' | 'build';
type Size = (typeof sizes)[number];

export function settingsDefinition(workflow: Workflow) {
  return workflow === 'plan'
    ? planStrictnessSchema.toJsonSchema({ fallback: { predicate: (context) => context.base } })
    : buildStrictnessSchema.toJsonSchema();
}

export interface PuniSettingRow {
  path: string;
  value: unknown;
  default: unknown;
  source: string;
  steps: readonly string[];
  cost: string;
  unit: string;
  effect: string;
}

function settingRows(
  values: Record<string, unknown>,
  defaults: Record<string, unknown>,
  schema: unknown,
  sourceOf: (path: string) => string,
  prefix = '',
): PuniSettingRow[] {
  const properties = isRecord(schema) && isRecord(schema['properties']) ? schema['properties'] : {};
  return Object.keys(values)
    .sort()
    .flatMap((key) => {
      const value = values[key];
      const initial = defaults[key];
      const path = prefix + key;
      const member = properties[key];
      if (isRecord(value))
        return settingRows(value, isRecord(initial) ? initial : {}, member, sourceOf, path + '.');
      const metadata = isRecord(member) ? member : {};
      return [
        {
          path,
          value,
          default: initial ?? null,
          source: sourceOf(path),
          cost:
            settingCost(path) ??
            (schema === undefined
              ? 'Legacy workflow routing applies.'
              : refuseCall('Missing cost description for ' + path)),
          steps: workflowSteps(path),
          unit: typeof metadata['title'] === 'string' ? metadata['title'] : typeof value,
          effect:
            typeof metadata['$comment'] === 'string'
              ? metadata['$comment']
              : 'Used by legacy plan routing.',
        },
      ];
    });
}

const historySchema = type({
  '+': 'reject',
  startedAttempts: 'number.integer >= 0',
  'minutesPerCall?': '(number > 0)[] > 0',
});

/** History is supplied by the caller for comparable calls. A round can start several attempts.
 * A latency sample describes those calls only. Concurrent work, owner waits and retries preclude
 * deriving elapsed workflow time from either a round count or a budget.
 */
function observations(history: string) {
  let observed: unknown;
  try {
    observed = JSON.parse(history);
  } catch (cause) {
    return refuseCall('history must be JSON', cause);
  }
  const sample = historySchema(observed);
  if (sample instanceof type.errors) return refuseCall('history ' + sample.summary);
  const minutes = sample.minutesPerCall?.toSorted((left, right) => left - right);
  if (!minutes) return { startedAttempts: sample.startedAttempts };
  const middle = Math.floor(minutes.length / 2);
  const upper = minutes[middle];
  const lower = minutes[Math.floor((minutes.length - 1) / 2)];
  if (upper === undefined || lower === undefined)
    return refuseCall('history requires a nonempty timing sample');
  return {
    startedAttempts: sample.startedAttempts,
    sampleSize: minutes.length,
    medianObservedMinutesPerCall: (upper + lower) / 2,
  };
}

export interface PuniSettingsExplanationOptions {
  readonly legacyPreset: (source: string) => unknown;
  readonly workflow: Workflow;
  readonly root: string;
  readonly commit: string;
  readonly settings?: string | undefined;
  readonly set?: string | undefined;
  readonly size: Size;
  readonly strictness?: PuniStrictness | undefined;
  readonly compare: boolean;
  readonly scenario: 'example' | 'k9s';
  readonly history?: string | undefined;
}

const platform =
  'Build uses the accepted merge choice, required proving review and passing gate on the reviewed revision. Live operations keep their own approvals.';

function memberAt(settings: unknown, path: string) {
  return path
    .split('.')
    .reduce<unknown>((value, key) => (isRecord(value) ? value[key] : undefined), settings);
}

type PlanPolicy = NonNullable<
  ReturnType<PuniPlanningSettingsResolver['resolve']>['strictnessSettings']
>;

const mergeWithoutGrant =
  'No standing grant applies. The owner merges unless their instruction grants merge for this goal and scope.';

function mergeCheckpoint(owner: PlanPolicy['owner']) {
  if (owner.mergeReservation === 'owner')
    return 'Merge is reserved for the owner. Leave the checked pull request pending.';
  const grant = owner.sourceMergeGrant;
  return grant
    ? `The owner decision at ${grant.ownerDecisionRef} permits routine source delivery to ${grant.repository} on ${grant.target} when the work is within the accepted scope and passes independent verification.`
    : mergeWithoutGrant;
}

function exampleWorkload(
  settings: PlanPolicy,
  size: Size,
  scenario: PuniSettingsExplanationOptions['scenario'],
) {
  const opportunities = scenario === 'k9s' ? 7 : 4;
  const limit = settings.migrationCompatibility
    ? 'unlimited'
    : settings.verification.maxDiscretionaryRoundsBySize[size];
  const callStop = settings.migrationCompatibility
    ? 'unlimited'
    : settings.agentBudget.askOwnerAfterCalls;
  const available = callStop === 'unlimited' ? Infinity : callStop;
  const requiredAttempts = 3;
  const requestedStress = Number(settings.stressDiscovery.runForSize[size]);
  const remaining = Math.max(0, available - requiredAttempts);
  const stressDiscovery = Math.min(remaining, requestedStress);
  const verifyLimit = Math.min(opportunities, limit === 'unlimited' ? Infinity : limit);
  const callsPerFinding = scenario === 'k9s' ? 2 : 1;
  const discoveryAttempts = Math.min(remaining - stressDiscovery, verifyLimit * callsPerFinding);
  const discretionaryVerify = Math.ceil(discoveryAttempts / callsPerFinding);
  const findingScores = discoveryAttempts - discretionaryVerify;
  return {
    workload:
      scenario === 'k9s'
        ? '7 verification opportunities and 8 score rounds before caps'
        : '4 discretionary verification opportunities and no new owner questions',
    assumption:
      'Start with one explore, one score and one draft, then eligible stress and optional verification. Assume one attempt per call and no time stop. ' +
      (scenario === 'k9s'
        ? 'Each admitted verification returns one changed finding to score.'
        : 'Verification produces no new findings.'),
    requiredAttempts,
    stressDiscovery,
    discretionaryVerify,
    findingScores,
    modeledAttempts: Math.min(available, requiredAttempts) + stressDiscovery + discoveryAttempts,
    requiresBudgetForExample:
      requiredAttempts + requestedStress + verifyLimit * callsPerFinding > available,
  };
}

function explanation(
  resolver: PuniPlanningSettingsResolver,
  options: PuniSettingsExplanationOptions,
) {
  const {
    workflow,
    size,
    scenario,
    root,
    commit: revision,
    settings: preset,
    strictness,
    set,
  } = options;
  const request = { root, commit: revision, settings: preset, strictness, set };
  if (workflow === 'build') {
    const {
      source,
      commit,
      digest,
      strictnessSettings: settings,
      defaults,
      provenance,
    } = resolver.resolveBuild(request);
    return {
      workflow,
      source,
      commit,
      digest,
      strictness: settings.strictness,
      rows: settingRows(
        settings,
        defaults,
        settingsDefinition(workflow),
        (path) => provenance[path] ?? refuseCall('Missing setting source for ' + path),
      ),
      bounds: {
        concurrentLeaves: settings.leaves.runAtOnce,
        discretionaryReviewRounds: settings.finalReview.maxDiscoveryRounds,
      },
      profiles: settings.agentProfiles,
      checkpoints: [platform],
      requiredWork: 'Required checks and revisions have no finite total attempt bound.',
    };
  }
  const resolveSize = (size: Size) =>
    resolver.resolve({ ...request, definition: planSettings, size });
  const resolved = resolveSize(size);
  const { source, commit, digest, strictnessSettings: settings } = resolved;
  if (!settings) {
    const preset =
      commit === null
        ? source === 'quick'
          ? planSettings.quick
          : {}
        : options.legacyPreset(source);
    return {
      workflow,
      source,
      commit,
      digest,
      strictness: 'legacy',
      rows: settingRows(resolved.values, planSettings.defaults, undefined, (path) =>
        memberAt(resolved.overrides, path) !== undefined
          ? 'override'
          : memberAt(preset, path) !== undefined
            ? source
            : 'default',
      ),
      checkpoints: [
        resolved.values.acceptance === 'owner'
          ? 'Owner accepts the final draft.'
          : 'Committed legacy waiver conditions apply.',
        mergeWithoutGrant,
        platform,
      ],
      requiredWork: 'Legacy routing has no shared attempt cap.',
    };
  }
  if (!resolved.defaults || !resolved.provenance)
    return refuseCall('Missing defaults or provenance in versioned plan snapshot');
  const provenance = resolved.provenance;
  const bounds = Object.fromEntries(
    sizes.map((forSize) => {
      const policy = forSize === size ? settings : resolveSize(forSize).strictnessSettings;
      if (!policy) return refuseCall('Missing strictness snapshot for ' + forSize);
      return [
        forSize,
        {
          questionRounds: policy.interview.maxQuestionRoundsBySize[forSize],
          discretionaryVerification: policy.migrationCompatibility
            ? 'unlimited'
            : policy.verification.maxDiscretionaryRoundsBySize[forSize],
          stressDiscovery: Number(policy.stressDiscovery.runForSize[forSize]),
          redrafts: policy.draft.maxAutomaticChangePasses,
          optionalOwnerReviews: policy.ownerReview.maxRoundsBeforeDeciding,
        },
      ];
    }),
  );
  const owner = settings.owner;
  const bars = owner.reviewDelegatedDecisionWhen;
  return {
    workflow,
    source,
    commit,
    digest,
    size,
    strictness: settings.strictness,
    rows: settingRows(
      settings,
      resolved.defaults,
      settingsDefinition(workflow),
      (path) => provenance[path] ?? refuseCall('Missing setting source for ' + path),
    ),
    riskFloor: settings.migrationCompatibility
      ? 'Committed migration preserves legacy risk routing.'
      : size === 'risky'
        ? 'Strict risky floors applied after overrides.'
        : 'Strict risky floors apply only to risky plans.',
    bounds,
    profiles: settings.migrationCompatibility
      ? { score: 'host default', verify: 'host default' }
      : settings.agentProfiles,
    budgetStop: settings.migrationCompatibility
      ? {
          askOwnerAfterCalls: 'unlimited',
          askOwnerAfterHours: resolved.values.autonomy?.budget?.hours ?? 'unlimited',
        }
      : settings.agentBudget,
    budgetTiming: settings.migrationCompatibility
      ? 'The migrated AFK elapsed budget is checked at legacy delegated routing boundaries.'
      : 'Before dispatch, count every started required, discretionary and retry attempt. At either limit, further dispatch needs owner action.',
    requiredWork:
      'A required claim still needs verification after optional discovery ends. If the shared budget stops dispatch, show the missing evidence and ask the owner how to proceed. Total attempts across continuations have no finite bound.',
    example: exampleWorkload(settings, size, scenario),
    checkpoints: [
      'Risky, irreversible, reopened and unsupported choices need owner evidence before acceptance.',
      'Group open choices with the evidence available before implementation.',
      mergeCheckpoint(owner),
      ...(size === 'risky' && !(settings.migrationCompatibility && owner.decidePointsWhenAbsent)
        ? ['Risky design approval waits for the design digest before task drafting.']
        : []),
      owner.requireInterviewApproval
        ? 'Owner approves the interview mockup or summary because owner.requireInterviewApproval is enabled.'
        : 'Interview approval is optional under owner.requireInterviewApproval.',
      settings.points.settle === 'owner'
        ? 'Owner decides substantive points because points.settle is owner.'
        : owner.decidePointsWhenAbsent
          ? 'Committed authority delegates supported reversible routine choices within the impact and confidence thresholds.'
          : 'Mixed settlement applies. Open decisions remain with the owner because absent-owner delegation is disabled.',
      owner.finalAcceptance === 'required' || size === 'risky'
        ? 'Owner accepts the verified draft because ' +
          (size === 'risky' ? 'the plan is risky.' : 'owner.finalAcceptance is required.')
        : 'Committed policy permits a conditional final waiver only with complete proof and settled required decisions.' +
          (bars
            ? ' Delegated impact at least ' +
              String(bars.impactAtLeastPercent) +
              '% with confidence below ' +
              String(bars.confidenceBelowPercent) +
              '% requires owner review.'
            : ''),
      platform,
    ],
  };
}

/** Each comparison selects a level on the same committed preset and applies the workflow floor for
 * each size independently. Example calls are opportunities admitted by discretionary caps. Actual
 * dispatch counts come only from supplied evidence, and budget exhaustion pauses further dispatch.
 */
export function settingsExplanation(
  resolver: PuniPlanningSettingsResolver,
  options: PuniSettingsExplanationOptions,
) {
  const selected = explanation(resolver, options);
  const comparison = () => {
    const overlay: unknown = JSON.parse(options.set ?? '{}');
    if (!isRecord(overlay)) return refuseCall('settings-override must be an object');
    const set = JSON.stringify(
      Object.fromEntries(Object.entries(overlay).filter(([key]) => key !== 'strictness')),
    );
    return strictnessLevels.map((strictness) =>
      explanation(resolver, { ...options, strictness, set }),
    );
  };
  return {
    recordsRevision: options.commit,
    ...selected,
    ...(options.compare ? { comparison: comparison() } : {}),
    ...(options.history === undefined ? {} : { observations: observations(options.history) }),
  };
}

export type PuniSettingsExplanation = ReturnType<typeof settingsExplanation>;
