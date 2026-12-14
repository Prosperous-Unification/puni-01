import { type } from 'arktype';
import type { DBAdapter } from 'better-auth';
import type { PuniWaysInRepository } from '@puni-monorepo/user-platform-ports';
import { storedTableOf } from './stored-table';

const identified = type({ '+': 'delete', id: 'string' });
const accountRow = type({ '+': 'delete', id: 'string', providerId: 'string' });

export function createWaysInRepository({
  authAdapter,
}: {
  readonly authAdapter: DBAdapter;
}): PuniWaysInRepository {
  const tables = {
    accounts: storedTableOf({ authAdapter, table: 'account', readRow: accountRow }),
    passkeys: storedTableOf({ authAdapter, table: 'passkey', readRow: identified }),
    sessions: storedTableOf({ authAdapter, table: 'session', readRow: identified }),
  };
  const linkIntents = storedTableOf({ authAdapter, table: 'link_intent', readRow: identified });
  const idsOf = (rows: readonly { readonly id: string }[]) => rows.map(({ id }) => id);
  return {
    async ofPerson(person) {
      const accounts = await tables.accounts.list({ userId: person });
      return {
        accounts: accounts.map(({ id, providerId }) => ({ id, provider: providerId })),
        passkeys: idsOf(await tables.passkeys.list({ userId: person })),
        sessions: idsOf(await tables.sessions.list({ userId: person })),
        linkIntents: idsOf(await linkIntents.list({ person })),
      };
    },
    remove: (kind, ids) => tables[kind].remove({ id: ids }),
    removeLinkIntentsOf: (person) => linkIntents.remove({ person }),
  };
}
