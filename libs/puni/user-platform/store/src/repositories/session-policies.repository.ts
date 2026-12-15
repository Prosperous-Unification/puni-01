import { type } from 'arktype';
import type { DBAdapter } from 'better-auth';
import type { PuniSessionPolicyRepository } from '@puni-monorepo/user-platform-ports';
import { storedTableOf } from './stored-table';

const policyRow = type({
  '+': 'delete',
  lifetimeSeconds: 'number.integer > 0',
  idleTimeoutSeconds: 'number.integer > 0',
});

export function createSessionPolicyRepository({
  authAdapter,
}: {
  readonly authAdapter: DBAdapter;
}): PuniSessionPolicyRepository {
  const policies = storedTableOf({ authAdapter, table: 'session_policy', readRow: policyRow });
  return { ofOrganization: (organization) => policies.find({ organization }) };
}
