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
  leaf: { '+': 'reject', maxDays: '0 < number <= 365' },
  /** `enabled` (on when left out) and `runs` count only for plans of form 1; the `plan` workflow refuses them. */
  stress: {
    '+': 'reject',
    'enabled?': 'boolean',
    'runs?': countFromOneSchemaText,
    rounds: countFromOneSchemaText,
    resolve: "'mixed' | 'owner'",
    minImpact: impactSchemaText,
    ownerAt: impactSchemaText,
    agentFrom: shareSchemaText,
    /** The confidence below which a point under `ownerAt` is only noted; left out, none is. */
    'minConfidence?': shareSchemaText,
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
    'confidence?': shareSchemaText,
    'rounds?': {
      '+': 'reject',
      'small?': countFromOneSchemaText,
      'normal?': countFromOneSchemaText,
      'risky?': countFromOneSchemaText,
    },
  },
  publish: { '+': 'reject', retries: 'number.integer >= 0' },
  /** `delegate`: the run settles what only the owner would, goal to review with nobody there. Left out, the owner does. */
  'autonomy?': {
    '+': 'reject',
    mode: "'owner' | 'delegate'",
    'budget?': { '+': 'reject', hours: '0 < number <= 72' },
  },
});

export type PuniPlanSettings = typeof schema.infer;

export const stressRunsByDefault = 3;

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
