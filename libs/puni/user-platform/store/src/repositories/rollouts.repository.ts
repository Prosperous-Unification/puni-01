import { type } from 'arktype';
import type { DBAdapter } from 'better-auth';
import type {
  PuniLinkPromptRepository,
  PuniRollout,
  PuniRolloutRepository,
  PuniRolloutSettingRepository,
} from '@puni-monorepo/user-platform-ports';
import { optionalText, storedTableOf } from './stored-table';

interface AuthStorage {
  readonly authAdapter: DBAdapter;
}

const optionalTime = type('Date | null').pipe((at) => at ?? undefined);
const rolloutRow = type({
  '+': 'delete',
  organization: 'string',
  state: "'off' | 'available' | 'enforced'",
  graceDate: optionalTime,
  openingAdmin: optionalText,
  openingConnection: optionalText,
  openingSignInAt: optionalTime,
});
const promptRow = type({
  '+': 'delete',
  organization: 'string',
  person: 'string',
  postponedAt: 'Date',
});

export function createRolloutRepository({ authAdapter }: AuthStorage): PuniRolloutRepository {
  const rollouts = storedTableOf({ authAdapter, table: 'rollout', readRow: rolloutRow });
  return {
    stateOf: async (organization) => (await rollouts.find({ organization }))?.state ?? 'off',
  };
}

/** Its caller holds organization:<id>, so no two writes of one organization's row meet. */
export function createRolloutSettingRepository({
  authAdapter,
}: AuthStorage): PuniRolloutSettingRepository {
  const rollouts = storedTableOf({ authAdapter, table: 'rollout', readRow: rolloutRow });
  return {
    byOrganization: (organization) => rollouts.find({ organization }),
    async save({ organization, ...settings }: PuniRollout) {
      const row = {
        graceDate: undefined,
        openingAdmin: undefined,
        openingConnection: undefined,
        openingSignInAt: undefined,
        ...settings,
      };
      const changed = await rollouts.replaceMatching({ organization }, row);
      if (changed === 0) await rollouts.add({ organization, ...row });
    },
    async listWithGraceDates() {
      const available = await rollouts.list({ state: 'available' });
      return available.filter(({ graceDate }) => graceDate !== undefined);
    },
  };
}

export function createLinkPromptRepository({ authAdapter }: AuthStorage): PuniLinkPromptRepository {
  const prompts = storedTableOf({ authAdapter, table: 'link_prompt', readRow: promptRow });
  return {
    byKey: ({ organization, person }) => prompts.find({ organization, person }),
    async postpone({ organization, person, postponedAt }) {
      const changed = await prompts.replaceMatching({ organization, person }, { postponedAt });
      if (changed === 0) await prompts.add({ organization, person, postponedAt });
    },
    removeOfOrganization: (organization) => prompts.remove({ organization }),
  };
}
