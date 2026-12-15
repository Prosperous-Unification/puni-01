import { type } from 'arktype';
import type { DBAdapter } from 'better-auth';
import type {
  PuniSessionPolicyChangeRepository,
  PuniSessionPolicyRepository,
} from '@puni-monorepo/user-platform-ports';
import { storedTableOf } from './stored-table';

const policyRow = type({
  '+': 'delete',
  lifetimeSeconds: 'number.integer > 0',
  idleTimeoutSeconds: 'number.integer > 0',
});

/** Organizations' session policies, one row each, which `set` adds or replaces. */
export function createSessionPolicyRepository({
  authAdapter,
}: {
  readonly authAdapter: DBAdapter;
}): PuniSessionPolicyRepository & PuniSessionPolicyChangeRepository {
  const policies = storedTableOf({ authAdapter, table: 'session_policy', readRow: policyRow });
  return {
    ofOrganization: (organization) => policies.find({ organization }),
    async set({ organization, lifetimeSeconds, idleTimeoutSeconds }) {
      const values = { lifetimeSeconds, idleTimeoutSeconds };
      if ((await policies.find({ organization })) === undefined) {
        await policies.add({ organization, ...values });
      } else {
        await policies.replace({ organization }, values);
      }
    },
  };
}
