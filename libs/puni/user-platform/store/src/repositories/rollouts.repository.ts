import { type } from 'arktype';
import type { DBAdapter } from 'better-auth';
import type {
  PuniFeedEvents,
  PuniLinkPromptRepository,
  PuniRecoveryRepository,
  PuniRollout,
  PuniRolloutRepository,
  PuniRolloutSettingRepository,
} from '@puni-monorepo/user-platform-ports';
import { queueOrganizationEvent } from './feed-queue.repository';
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
const recoveryRow = type({
  '+': 'delete',
  organization: 'string',
  owner: 'string',
  session: 'string',
  openedAt: 'Date',
  endsAt: 'Date',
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

/**
 * Its caller holds organization:<id>, so no two writes of one organization's row meet. Each write is
 * told of on the organization's rollout.
 */
export function createRolloutSettingRepository({
  authAdapter,
  feedEvents,
}: AuthStorage & { readonly feedEvents: PuniFeedEvents }): PuniRolloutSettingRepository {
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
      const { state, graceDate } = row;
      const payload = { state, ...(graceDate && { graceDate: graceDate.toISOString() }) };
      await queueOrganizationEvent(feedEvents, organization, { kind: 'rollout-changed', payload });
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

export function createRecoveryRepository({ authAdapter }: AuthStorage): PuniRecoveryRepository {
  const recoveries = storedTableOf({ authAdapter, table: 'recovery', readRow: recoveryRow });
  return {
    open: (recovery) => recoveries.add({ ...recovery }),
    async openOf({ organization, session, at }) {
      const where = [
        { field: 'organization', value: organization },
        { field: 'session', value: session },
        { field: 'endsAt', operator: 'gt' as const, value: at },
      ];
      const order = { field: 'endsAt', direction: 'desc' } as const;
      return (await recoveries.listWhere(where, { order, limit: 1 }))[0];
    },
    async latestOfSession(session) {
      const where = [{ field: 'session', value: session }];
      const order = { field: 'endsAt', direction: 'desc' } as const;
      return (await recoveries.listWhere(where, { order, limit: 1 }))[0];
    },
  };
}
