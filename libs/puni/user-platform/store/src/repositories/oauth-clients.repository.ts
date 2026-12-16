import { type } from 'arktype';
import type { DBAdapter } from 'better-auth';
import type {
  PuniClientOriginRepository,
  PuniDcrSettingRepository,
} from '@puni-monorepo/user-platform-ports';
import { optionalText, storedTableOf } from './stored-table';

interface AuthStorage {
  readonly authAdapter: DBAdapter;
}

const clientRow = type({ '+': 'delete', clientId: 'string', clientDiscoveryId: optionalText });
const dcrRow = type({ '+': 'delete', id: 'string', dcrAllowed: 'boolean' });

/** oauth-provider's clients, of which one a metadata document describes has a discovery id. */
export function createClientOriginRepository({
  authAdapter,
}: AuthStorage): PuniClientOriginRepository {
  const clients = storedTableOf({ authAdapter, table: 'oauthClient', readRow: clientRow });
  return {
    async originOf(client) {
      const row = await clients.find({ clientId: client });
      if (row === undefined) return undefined;
      return row.clientDiscoveryId === undefined ? 'registration' : 'metadata-document';
    },
  };
}

/** The organization's dcrAllowed column; its caller holds organization:<id>. */
export function createDcrSettingRepository({ authAdapter }: AuthStorage): PuniDcrSettingRepository {
  const organizations = storedTableOf({ authAdapter, table: 'organization', readRow: dcrRow });
  return {
    async dcrSettingOf(organization) {
      const row = await organizations.find({ id: organization });
      if (row === undefined) return undefined;
      return row.dcrAllowed ? 'allowed' : 'refused';
    },
    saveDcrSetting: ({ organization, dcr }) =>
      organizations.replace({ id: organization }, { dcrAllowed: dcr === 'allowed' }),
  };
}
