import { type } from 'arktype';
import { type DBAdapter, generateId } from 'better-auth';
import { sql } from 'drizzle-orm';
import type {
  PuniDomainClaimRepository,
  PuniJoinPolicy,
  PuniJoinPolicyRepository,
  PuniJoinRequestRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import type { PuniStoreTransactions } from '../running-transaction';
import { join_policy as postgresPolicies } from '../tables/postgres';
import { join_policy as sqlitePolicies } from '../tables/sqlite';
import { storedRole } from './people.repository';
import { optionalText, storedTableOf } from './stored-table';

const optionalTime = type('Date | null').pipe((at) => at ?? undefined);

const claimRow = type({
  '+': 'delete',
  organization: 'string',
  domain: 'string',
  challenge: 'string',
  state: "'pending' | 'verified' | 'lapsed'",
  missingSince: optionalTime,
  discoveryConnection: optionalText,
});

const requestRow = type({
  '+': 'delete',
  id: 'string',
  organization: 'string',
  person: 'string',
  state: "'open' | 'approved' | 'refused'",
  decidedBy: optionalText,
  decidedAt: optionalTime,
});

const policyKey = { '+': 'delete', organization: 'string', domain: 'string' } as const;
const policyRow = type({
  ...policyKey,
  mode: "'invite-only' | 'request-to-join'",
  defaultRole: 'null',
})
  .pipe(({ organization, domain, mode }): PuniJoinPolicy => ({ organization, domain, mode }))
  .or(type({ ...policyKey, mode: "'automatic'", defaultRole: storedRole }));

export function createDomainClaimRepository({
  authAdapter,
}: {
  readonly authAdapter: DBAdapter;
}): PuniDomainClaimRepository {
  const claims = storedTableOf({ authAdapter, table: 'organization_domain', readRow: claimRow });
  return {
    add: ({ organization, domain, challenge, state, missingSince }) =>
      claims.add({ organization, domain, challenge, state, missingSince }),
    byKey: ({ organization, domain }) => claims.find({ organization, domain }),
    ofOrganization: (organization) => claims.list({ organization }),
    verifiedClaimOf: (domain) => claims.find({ domain, state: 'verified' }),
    verifiedClaims: () => claims.list({ state: 'verified' }),
    replace: ({ organization, domain, challenge, state, missingSince }) =>
      claims.replace({ organization, domain }, { challenge, state, missingSince }),
    nameDiscoveryConnection: ({ organization, domain, connection }) =>
      claims.replace({ organization, domain }, { discoveryConnection: connection }),
    async forgetDiscoveryConnection(connection) {
      await claims.replaceMatching(
        { discoveryConnection: connection },
        { discoveryConnection: undefined },
      );
    },
  };
}

export function createJoinPolicyRepository({
  storeTransactions,
  authAdapter,
  transactionRunner,
}: {
  readonly storeTransactions: Pick<
    PuniStoreTransactions<'sqlite' | 'postgres', unknown>,
    'dialect' | 'runningTransaction'
  >;
  readonly authAdapter: DBAdapter;
  readonly transactionRunner: PuniTransactionRunner;
}): PuniJoinPolicyRepository {
  const policies = storedTableOf({ authAdapter, table: 'join_policy', readRow: policyRow });
  const table = storeTransactions.dialect === 'sqlite' ? sqlitePolicies : postgresPolicies;
  const [id, organization, domain, mode, defaultRole] = [
    table.id,
    table.organization,
    table.domain,
    table.mode,
    table.defaultRole,
  ].map(({ name }) => sql.identifier(name));
  const set = async (policy: PuniJoinPolicy): Promise<void> => {
    const transaction = storeTransactions.runningTransaction();
    if (transaction === undefined) return transactionRunner.run(() => set(policy));
    const role = policy.mode === 'automatic' ? policy.defaultRole : null;
    // better-auth's adapter has no upsert, and of two requests that look first one would fail.
    await transaction.execute(
      sql`insert into ${table} (${id}, ${organization}, ${domain}, ${mode}, ${defaultRole})
        values (${generateId()}, ${policy.organization}, ${policy.domain}, ${policy.mode}, ${role})
        on conflict (${organization}, ${domain}) do update
        set ${mode} = excluded.${mode}, ${defaultRole} = excluded.${defaultRole}`,
    );
  };
  return {
    byKey: (key) => policies.find({ organization: key.organization, domain: key.domain }),
    set,
  };
}

export function createJoinRequestRepository({
  authAdapter,
}: {
  readonly authAdapter: DBAdapter;
}): PuniJoinRequestRepository {
  const requests = storedTableOf({ authAdapter, table: 'join_request', readRow: requestRow });
  return {
    add: ({ id, organization, person, state, decidedBy, decidedAt }) =>
      requests.add({ id, organization, person, state, decidedBy, decidedAt }),
    byId: (id) => requests.find({ id }),
    openOf: ({ organization, person }) => requests.find({ organization, person, state: 'open' }),
    openOfOrganization: (organization) => requests.list({ organization, state: 'open' }),
    decide: ({ id, state, decidedBy, decidedAt }) =>
      requests.replace({ id }, { state, decidedBy, decidedAt }),
  };
}
