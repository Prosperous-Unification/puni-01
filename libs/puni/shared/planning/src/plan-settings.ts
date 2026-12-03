import { defaultSettleSettings } from '@puni-monorepo/shared-points';
import { type as arktype } from 'arktype';
import {
  acceptance,
  count,
  impact,
  judgeOrder,
  type SettingsDefinition,
  share,
} from './settings-definition';

const schema = arktype({
  '+': 'reject',
  acceptance,
  /** The most days a leaf may be estimated at. */
  leaf: { '+': 'reject', maxDays: '0 < number <= 365' },
  /** The stress test: whether and how long it runs, and the points library's settle settings. */
  stress: {
    '+': 'reject',
    enabled: 'boolean',
    /** The most discovery runs. */
    runs: count,
    /** The most times the decided changes are made before the owner is asked. */
    rounds: count,
    resolve: "'mixed' | 'owner'",
    minImpact: impact,
    ownerAt: impact,
    agentFrom: share,
  },
  /** How often publishing tries again when the remote has moved. */
  publish: { '+': 'reject', retries: 'number.integer >= 0' },
});

/** What a plan can be told: who accepts it, how big a leaf may be and how it is stress-tested. */
export type PlanSettings = typeof schema.infer;

/** The settings of `plan`. */
export const planSettings: SettingsDefinition<PlanSettings> = {
  workflow: 'plan',
  schema,
  defaults: {
    acceptance: 'owner',
    leaf: { maxDays: 2 },
    stress: { enabled: true, runs: 3, rounds: 2, ...defaultSettleSettings },
    publish: { retries: 5 },
  },
  quick: { stress: { enabled: false } },
  judgeSettings: ({ stress }) =>
    judgeOrder(['stress.minImpact', stress.minImpact], ['stress.ownerAt', stress.ownerAt]),
};
