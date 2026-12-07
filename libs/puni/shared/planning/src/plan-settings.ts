import { defaultSettleSettings } from '@puni-monorepo/shared-points';
import { type as arktype } from 'arktype';
import {
  countFromOneSchemaText,
  impactSchemaText,
  shareSchemaText,
} from '@puni-monorepo/shared-points';
import {
  acceptanceModeSchemaText,
  judgeOrder,
  type PuniPlanningSettingsDefinition,
} from './settings-definition';

const schema = arktype({
  '+': 'reject',
  acceptance: acceptanceModeSchemaText,
  /** The most days a leaf may be estimated at. */
  leaf: { '+': 'reject', maxDays: '0 < number <= 365' },
  /**
   * The stress test and the points library's settle settings. `enabled` (on when left out) and
   * `runs` (at most {@link stressRunsByDefault} when left out) count only for plans of form 1; the
   * `plan` workflow refuses them.
   */
  stress: {
    '+': 'reject',
    'enabled?': 'boolean',
    /** The most discovery runs. */
    'runs?': countFromOneSchemaText,
    /** The most times the decided changes are made before the owner is asked. */
    rounds: countFromOneSchemaText,
    resolve: "'mixed' | 'owner'",
    minImpact: impactSchemaText,
    ownerAt: impactSchemaText,
    agentFrom: shareSchemaText,
    /** The confidence below which a point under `ownerAt` is only noted; left out, none is. */
    'minConfidence?': shareSchemaText,
    /** Whether a plan of each size is stress-tested; a size left out keeps the `plan` workflow's own. */
    'bySize?': {
      '+': 'reject',
      'small?': 'boolean',
      'normal?': 'boolean',
      'risky?': 'boolean',
    },
  },
  /**
   * When the owner is asked: no more once the plan confidence reaches `confidence`, and in at most
   * `rounds` rounds for a plan of each size. What is left out keeps the `plan` workflow's own.
   */
  'ask?': {
    '+': 'reject',
    'confidence?': shareSchemaText,
    'rounds?': {
      '+': 'reject',
      'small?': countFromOneSchemaText,
      'normal?': countFromOneSchemaText,
      'risky?': countFromOneSchemaText,
    },
  },
  /** How often publishing tries again when the remote has moved. */
  publish: { '+': 'reject', retries: 'number.integer >= 0' },
  /**
   * Whether the run settles what only the owner would (`delegate`), so that it goes from its goal
   * to the owner's review with nobody there, and within how many hours. Left out, the owner does.
   */
  'autonomy?': {
    '+': 'reject',
    mode: "'owner' | 'delegate'",
    'budget?': { '+': 'reject', hours: '0 < number <= 72' },
  },
});

/** What a plan can be told: who accepts it, how big a leaf may be and how it is stress-tested. */
export type PuniPlanSettings = typeof schema.infer;

/** The most discovery runs of a stress test of a plan of form 1 whose settings name none. */
export const stressRunsByDefault = 3;

/** The settings of `plan`. */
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
  judgeSettings: ({ stress, acceptance, autonomy }) => [
    ...judgeOrder(['stress.minImpact', stress.minImpact], ['stress.ownerAt', stress.ownerAt]),
    ...(acceptance === 'waived' && autonomy?.mode === 'delegate'
      ? ["a run that delegates the owner's decisions cannot also waive their acceptance"]
      : []),
  ],
};
