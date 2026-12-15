import {
  countFromOneSchemaText,
  defaultSettleSettings,
  percentSchemaText,
} from '@puni-monorepo/shared-points';
import { type as arktype } from 'arktype';
import {
  acceptanceModeSchemaText,
  judgeOrder,
  type PuniPlanningSettingsDefinition,
} from './settings-definition';

/** The most moves of the remote one publish step retries, as `publish.retries` allows; the closing publish task bounds its loop by it. */
export const publishRetriesLimit = 50;

/** Every impact and confidence is a percentage, a whole number from 0 to 100. */
const schema = arktype({
  '+': 'reject',
  acceptance: acceptanceModeSchemaText,
  leaf: { '+': 'reject', maxDays: '0 < number <= 365' },
  /** `enabled` and `runs` are in plans filed with them; the `plan` workflow refuses them in new settings. */
  stress: {
    '+': 'reject',
    'enabled?': 'boolean',
    'runs?': countFromOneSchemaText,
    rounds: countFromOneSchemaText,
    resolve: "'mixed' | 'owner'",
    minImpact: percentSchemaText,
    ownerAt: percentSchemaText,
    agentFrom: percentSchemaText,
    /** The confidence below which a point under `ownerAt` is only noted; left out, none is. */
    'minConfidence?': percentSchemaText,
    'bySize?': {
      '+': 'reject',
      'small?': 'boolean',
      'normal?': 'boolean',
      'risky?': 'boolean',
    },
  },
  /** The owner is asked no more once plan confidence reaches `confidence`; what is left out keeps the workflow's own. */
  'ask?': {
    '+': 'reject',
    'confidence?': percentSchemaText,
    'rounds?': {
      '+': 'reject',
      'small?': countFromOneSchemaText,
      'normal?': countFromOneSchemaText,
      'risky?': countFromOneSchemaText,
    },
  },
  publish: { '+': 'reject', retries: '0 <= number.integer <= 50' },
  /** How long the owner's reviews may go on; what is left out keeps `planReviewLimits` of the plan workflow. */
  'review?': {
    '+': 'reject',
    /** After this many reviews, a point found later with an impact below `lowImpactBelow` is dropped. */
    'lowImpactPointsAfter?': countFromOneSchemaText,
    'lowImpactBelow?': percentSchemaText,
    /** The last review: it offers accept and not revise, and defers to the owner what is still open. */
    'maxReviews?': countFromOneSchemaText,
  },
  /** `delegate`: the run settles what only the owner would, goal to review with nobody there. Left out, the owner does. */
  'autonomy?': {
    '+': 'reject',
    mode: "'owner' | 'delegate'",
    'budget?': { '+': 'reject', hours: '0 < number <= 72' },
    /**
     * With these bars, `mode: 'delegate'` and `acceptance: 'waived'`, a run waives the owner's
     * acceptance unless a point it decided for them has impact `ownerAt` or more and confidence
     * below `agentFrom`, or is one it left open for them. Left out, the owner accepts.
     */
    'accept?': { '+': 'reject', ownerAt: percentSchemaText, agentFrom: percentSchemaText },
  },
  /**
   * The run plans together with the person: an interview of follow-up questions first, and only
   * after it the run decides for them by the bars of `autonomy.accept`. Left out, it plans as before.
   */
  'together?': 'true',
});

export type PuniPlanSettings = typeof schema.infer;

/** `together` is refused without a waived acceptance and `autonomy.accept`: after the interview's yes a run needs the bars that say what it decides alone. */
export const planSettings: PuniPlanningSettingsDefinition<PuniPlanSettings> = {
  workflow: 'plan',
  schema,
  defaults: {
    acceptance: 'owner',
    leaf: { maxDays: 2 },
    stress: { rounds: 2, ...defaultSettleSettings },
    publish: { retries: 5 },
  },
  quick: { stress: { rounds: 1 } },
  judgeSettings: ({ stress, acceptance, autonomy, together }) => [
    ...judgeOrder(['stress.minImpact', stress.minImpact], ['stress.ownerAt', stress.ownerAt]),
    ...(acceptance === 'waived' && autonomy?.mode === 'delegate' && autonomy.accept === undefined
      ? [
          "a run that delegates the owner's decisions waives their acceptance only with autonomy.accept",
        ]
      : []),
    ...(autonomy?.accept !== undefined && (acceptance !== 'waived' || autonomy.mode !== 'delegate')
      ? ["autonomy.accept does nothing unless acceptance is waived and autonomy.mode is 'delegate'"]
      : []),
    ...(together === true && (acceptance !== 'waived' || autonomy?.accept === undefined)
      ? [
          'together needs acceptance waived and the bars of autonomy.accept, by which the run decides for the person after the interview',
        ]
      : []),
  ],
};
