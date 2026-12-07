import { type as arktype } from 'arktype';
import { impactSchemaText } from '@puni-monorepo/shared-points';
import {
  acceptanceModeSchemaText,
  type PuniPlanningSettingsDefinition,
} from './settings-definition';

const schema = arktype({
  '+': 'reject',
  acceptance: acceptanceModeSchemaText,
  /** The impact from which a question of the inspection must be traced. */
  traceAt: impactSchemaText,
  /** How often publishing tries again when the remote has moved. */
  publish: { '+': 'reject', retries: 'number.integer >= 0' },
});

/** What an intent can be told: who accepts it and what it must trace. */
export type PuniIntentSettings = typeof schema.infer;

/** The settings of `intent`. */
export const intentSettings: PuniPlanningSettingsDefinition<PuniIntentSettings> = {
  workflow: 'intent',
  schema,
  defaults: { acceptance: 'owner', traceAt: 7, publish: { retries: 5 } },
  quick: {},
  judgeSettings: () => [],
};
