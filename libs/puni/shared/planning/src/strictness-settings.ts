import { isRecord } from '@puni-monorepo/shared-checkout';
import { countFromOneSchemaText, percentSchemaText } from '@puni-monorepo/shared-points';
import { type } from 'arktype';
import { publishRetriesLimit } from './settings-definition';

/** Standard JSON Schema annotations keep display units and effects available without replacing type errors. */
const settingMetadata = (unit: string, effect: string) => ({ title: unit, $comment: effect });

export const strictnessSchema = type("'light' | 'standard' | 'strict'");
export type PuniStrictness = typeof strictnessSchema.infer;

const count = type(countFromOneSchemaText);
const percent = type(percentSchemaText);
const migrationLimit = count.or("'unlimited'");
const bySize = <Value>(value: Value) => ({ small: value, normal: value, risky: value });
const version = {
  schemaVersion: type('2').configure(
    settingMetadata('format version', 'Selects the versioned settings reader'),
  ),
  strictness: strictnessSchema.configure(
    settingMetadata('level', 'Selects the shipped workflow defaults'),
  ),
} as const;

const profile = type('string > 0').configure(
  settingMetadata('profile name', 'A host profile controlling model and effort per call'),
);
const scoreProfile = { score: profile };
const reviewBars = {
  impactAtLeastPercent: percent.configure(
    settingMetadata(
      'whole percent',
      'At or above this impact, the paired confidence threshold can require final owner review',
    ),
  ),
  confidenceBelowPercent: percent.configure(
    settingMetadata(
      'whole percent',
      'Below this confidence, a decision meeting the paired impact threshold requires final owner review',
    ),
  ),
};
const owner = {
  'sourceMergeGrant?': {
    repository: type("'Prosperous-Unification/puni-01'").configure(
      settingMetadata(
        'repository',
        'Identifies the source repository covered by the standing grant',
      ),
    ),
    target: type("'main'").configure(
      settingMetadata('branch', 'Limits protected source delivery to this target'),
    ),
    scope: type("'routine-source-delivery'").configure(
      settingMetadata(
        'delivery scope',
        'Covers independently verified routine source changes within the accepted scope',
      ),
    ),
    ownerDecisionRef: type(/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.md#[a-zA-Z0-9_-]+$/u).configure(
      settingMetadata(
        'records reference',
        'Identifies the owner instruction by records-relative Markdown path and anchor',
      ),
    ),
  },
  'mergeReservation?': type("'owner'").configure(
    settingMetadata(
      'merge reservation',
      'Reserves the merge for the owner even when the preset carries a standing grant',
    ),
  ),
  finalAcceptance: type("'required' | 'conditional-waiver'").configure(
    settingMetadata('acceptance policy', 'Required adds a final owner stop'),
  ),
  decidePointsWhenAbsent: type('boolean').configure(
    settingMetadata(
      'switch',
      'A committed grant lets the workflow settle eligible routine decisions while the owner is absent',
    ),
  ),
  requireInterviewApproval: type('boolean').configure(
    settingMetadata('switch', 'Require personal approval of the interview'),
  ),
  'reviewDelegatedDecisionWhen?': reviewBars,
};

/** Unlimited is a migration sentinel only at the old dispatch and discovery boundaries. */
export function unlimitedLimitPath(
  settings: Readonly<Record<string, unknown>>,
): string[] | undefined {
  const budget = settings['agentBudget'];
  if (isRecord(budget)) {
    const key = Object.keys(budget).find((name) => budget[name] === 'unlimited');
    if (key !== undefined) return ['agentBudget', key];
  }
  const verification = settings['verification'];
  const rounds = isRecord(verification) ? verification['maxDiscretionaryRoundsBySize'] : undefined;
  if (isRecord(rounds)) {
    const size = Object.keys(rounds).find((name) => rounds[name] === 'unlimited');
    if (size !== undefined) return ['verification', 'maxDiscretionaryRoundsBySize', size];
  }
  return undefined;
}

export const planStrictnessSchema = type({
  ...version,
  'migrationCompatibility?': type("'preserve-legacy'").configure(
    settingMetadata(
      'migration mode',
      'Keeps the committed legacy budget boundaries and risk routing',
    ),
  ),
  owner,
  sizing: {
    normalAtImpactPercent: percent.configure(
      settingMetadata(
        'whole percent',
        'Impact at or above this threshold makes an automatically sized plan at least normal, which can add discovery work',
      ),
    ),
  },
  points: {
    settle: type("'mixed' | 'owner'").configure(
      settingMetadata('settlement policy', 'Owner reserves substantive choices'),
    ),
    onlyNoteImpactBelowPercent: percent.configure(
      settingMetadata(
        'whole percent',
        'Note eligible points below this impact. Lower keeps more findings open for a decision',
      ),
    ),
    onlyNoteConfidenceBelowPercent: percent.configure(
      settingMetadata(
        'whole percent',
        'Lower keeps more uncertain points below owner impact in play',
      ),
    ),
    askOwnerAtImpactPercent: percent.configure(
      settingMetadata(
        'whole percent',
        'At or above this impact an eligible point needs the owner. Lower reserves more decisions',
      ),
    ),
    autoChooseAtConfidencePercent: percent.configure(
      settingMetadata(
        'whole percent',
        'Automatic choice requires the winning option to reach this confidence as well as a supported reversible recommendation',
      ),
    ),
  },
  interview: {
    stopAtPlanConfidencePercent: percent.configure(
      settingMetadata(
        'whole percent',
        'Stop asking when aggregate plan confidence reaches this percentage. Higher can extend the interview',
      ),
    ),
    maxQuestionRoundsBySize: bySize(
      count.configure(settingMetadata('rounds', 'Maximum recurring question rounds for this size')),
    ),
  },
  stressDiscovery: {
    runForSize: bySize(
      type('boolean').configure(
        settingMetadata('switch', 'Enable one independent discovery call for this size'),
      ),
    ),
  },
  draft: {
    maxAutomaticChangePasses: count.configure(
      settingMetadata('passes', 'Maximum redrafts applying point changes'),
    ),
  },
  verification: {
    maxDiscretionaryRoundsBySize: bySize(
      migrationLimit.configure(
        settingMetadata('rounds', 'Maximum optional verifier calls for this size'),
      ),
    ),
    onlyNoteNewFindingsBelowImpactPercent: percent.configure(
      settingMetadata('whole percent', 'Lower keeps more verifier discoveries actionable'),
    ),
    recheck: type("'changed-evidence' | 'full-draft'").configure(
      settingMetadata('recheck policy', 'Full draft checks each changed draft'),
    ),
  },
  scoring: {
    reuseUnchangedPoints: type('boolean').configure(
      settingMetadata('switch', 'Reuse avoids scoring identical inputs again'),
    ),
  },
  agentBudget: {
    askOwnerAfterCalls: migrationLimit.configure(
      settingMetadata(
        'calls',
        'After this many started agent attempts, including retries, ask the owner before dispatching another',
      ),
    ),
    askOwnerAfterHours: type("0 < number <= 72 | 'unlimited'").configure(
      settingMetadata('hours', 'Elapsed hours before the next agent dispatch needs owner input'),
    ),
  },
  ownerReview: {
    dropNewUntracedPoints: {
      afterCompletedReviews: count.configure(
        settingMetadata('rounds', 'Completed owner reviews before filtering new incidental points'),
      ),
      impactBelowPercent: percent.configure(
        settingMetadata('whole percent', 'Lower retains more late review findings'),
      ),
    },
    maxRoundsBeforeDeciding: count.configure(
      settingMetadata('rounds', 'Last optional review round, with required approvals still due'),
    ),
  },
  agentProfiles: { ...scoreProfile, verify: profile },
  leaf: {
    maxDays: type('0 < number <= 365').configure(
      settingMetadata('days', 'Maximum estimated days per leaf'),
    ),
  },
  publish: {
    retries: type('number.integer >= 0')
      .atMost(publishRetriesLimit)
      .configure(
        settingMetadata('retries', 'Additional publication attempts after the remote moves'),
      ),
  },
})
  .onDeepUndeclaredKey('reject')
  .narrow((settings, context) => {
    if (settings.migrationCompatibility === 'preserve-legacy') return true;
    const path = unlimitedLimitPath(settings);
    return (
      path === undefined ||
      context.reject({ path, expected: 'a finite limit outside migrationCompatibility' })
    );
  });

export const buildStrictnessSchema = type({
  ...version,
  leaves: { runAtOnce: count.configure(settingMetadata('workers', 'Concurrent leaf workers')) },
  finalReview: {
    maxDiscoveryRounds: count.configure(
      settingMetadata('rounds', 'Optional discovery rounds on the reviewed revision'),
    ),
  },
  agentProfiles: scoreProfile,
}).onDeepUndeclaredKey('reject');

export type PuniPlanStrictnessSettings = typeof planStrictnessSchema.infer;
export type PuniBuildStrictnessSettings = typeof buildStrictnessSchema.infer;

/** A level describes the work. Only an explicit policy in the pinned preset supplies owner authority. */
const ownerCheckpoints = {
  finalAcceptance: 'required',
  decidePointsWhenAbsent: false,
  requireInterviewApproval: false,
} as const;

type Levels<Value> = Readonly<Record<PuniStrictness, Value>>;
const scoreProfiles = { light: 'score-medium', standard: 'score-medium', strict: 'score-high' };
const byPlanSize = (small: number, normal: number, risky: number) => ({ small, normal, risky });

export function planStrictnessDefaults(strictness: PuniStrictness) {
  const atLevel = <const Value>(levels: Levels<Value>) => levels[strictness];
  return {
    schemaVersion: 2,
    strictness,
    owner: { ...ownerCheckpoints },
    sizing: { normalAtImpactPercent: atLevel({ light: 75, standard: 70, strict: 60 }) },
    points: {
      settle: strictness === 'strict' ? 'owner' : 'mixed',
      onlyNoteImpactBelowPercent: atLevel({ light: 50, standard: 30, strict: 10 }),
      onlyNoteConfidenceBelowPercent: atLevel({ light: 50, standard: 0, strict: 0 }),
      askOwnerAtImpactPercent: atLevel({ light: 75, standard: 70, strict: 60 }),
      autoChooseAtConfidencePercent: atLevel({ light: 65, standard: 70, strict: 80 }),
    },
    interview: {
      stopAtPlanConfidencePercent: atLevel({ light: 75, standard: 80, strict: 90 }),
      maxQuestionRoundsBySize: atLevel({
        light: byPlanSize(1, 2, 3),
        standard: byPlanSize(1, 3, 3),
        strict: byPlanSize(2, 4, 4),
      }),
    },
    stressDiscovery: {
      runForSize: { small: strictness === 'strict', normal: strictness !== 'light', risky: true },
    },
    draft: { maxAutomaticChangePasses: atLevel({ light: 1, standard: 2, strict: 4 }) },
    verification: {
      maxDiscretionaryRoundsBySize: atLevel({
        light: byPlanSize(1, 2, 4),
        standard: byPlanSize(2, 3, 4),
        strict: byPlanSize(3, 5, 6),
      }),
      onlyNoteNewFindingsBelowImpactPercent: atLevel({ light: 50, standard: 30, strict: 0 }),
      recheck: strictness === 'strict' ? 'full-draft' : 'changed-evidence',
    },
    scoring: { reuseUnchangedPoints: strictness !== 'strict' },
    agentBudget: {
      askOwnerAfterCalls: atLevel({ light: 14, standard: 22, strict: 34 }),
      askOwnerAfterHours: atLevel({ light: 2, standard: 4, strict: 8 }),
    },
    ownerReview: {
      dropNewUntracedPoints: {
        afterCompletedReviews: atLevel({ light: 2, standard: 3, strict: 5 }),
        impactBelowPercent: strictness === 'strict' ? 50 : 80,
      },
      maxRoundsBeforeDeciding: atLevel({ light: 4, standard: 8, strict: 10 }),
    },
    agentProfiles: {
      score: scoreProfiles[strictness],
      verify: strictness === 'strict' ? 'verify-high' : 'verify-medium',
    },
    leaf: { maxDays: 2 },
    publish: { retries: 5 },
  } satisfies PuniPlanStrictnessSettings;
}

export function buildStrictnessDefaults(strictness: PuniStrictness): PuniBuildStrictnessSettings {
  return {
    schemaVersion: 2,
    strictness,
    leaves: { runAtOnce: strictness === 'standard' ? 4 : 2 },
    finalReview: { maxDiscoveryRounds: { light: 1, standard: 3, strict: 5 }[strictness] },
    agentProfiles: { score: scoreProfiles[strictness] },
  };
}
