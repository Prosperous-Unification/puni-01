import { type } from 'arktype';
import type { DBAdapter } from 'better-auth';
import type {
  PuniLinkedMethodRepository,
  PuniRolloutRepository,
} from '@puni-monorepo/user-platform-ports';
import { storedTableOf } from './stored-table';

const accountRow = type({ '+': 'delete', id: 'string', providerId: 'string', accountId: 'string' });
const sessionRow = type({ '+': 'delete', id: 'string' });
const rolloutRow = type({ '+': 'delete', state: "'off' | 'available' | 'enforced'" });

export function createLinkedMethodRepository({
  authAdapter,
}: {
  readonly authAdapter: DBAdapter;
}): PuniLinkedMethodRepository {
  const accounts = storedTableOf({ authAdapter, table: 'account', readRow: accountRow });
  const sessions = storedTableOf({ authAdapter, table: 'session', readRow: sessionRow });
  return {
    async ofPerson(person) {
      const rows = await accounts.list({ userId: person });
      return rows
        .map(({ id, providerId, accountId }) => ({ id, provider: providerId, subject: accountId }))
        .sort((one, other) => one.id.localeCompare(other.id));
    },
    async sessionsMadeBy(person, { provider, subject }) {
      const key = { userId: person, signInProviderId: provider, signInAccountId: subject };
      return (await sessions.list(key)).map(({ id }) => id);
    },
  };
}

export function createRolloutRepository({
  authAdapter,
}: {
  readonly authAdapter: DBAdapter;
}): PuniRolloutRepository {
  const rollouts = storedTableOf({ authAdapter, table: 'rollout', readRow: rolloutRow });
  return {
    stateOf: async (organization) => (await rollouts.find({ organization }))?.state ?? 'off',
  };
}
