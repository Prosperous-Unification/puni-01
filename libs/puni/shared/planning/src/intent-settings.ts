import { type as arktype } from 'arktype';
import { impactSchemaText } from '@puni-monorepo/shared-points';
import {
  acceptanceModeSchemaText,
  type PuniPlanningSettingsDefinition,
} from './settings-definition';

const schema = arktype({
  '+': 'reject',
  acceptance: acceptanceModeSchemaText,
  traceAt: impactSchemaText,
  publish: { '+': 'reject', retries: 'number.integer >= 0' },
});

export type PuniIntentSettings = typeof schema.infer;

export const intentSettings: PuniPlanningSettingsDefinition<PuniIntentSettings> = {
  workflow: 'intent',
  schema,
  defaults: { acceptance: 'owner', traceAt: 7, publish: { retries: 5 } },
  quick: {},
  judgeSettings: () => [],
};
