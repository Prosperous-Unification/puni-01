import { acquireActiveSCIMUserLink } from '@better-auth/scim';
import { type } from 'arktype';
import { type DBAdapter, getCurrentAdapter } from 'better-auth';
import { isAPIError } from 'better-auth/api';
import type {
  PuniIdpCertificateRepository,
  PuniLinkedIdentityRepository,
  PuniLinkIntentRepository,
  PuniScimLinkRepository,
  PuniSessionRepository,
  PuniSessionStampRepository,
  PuniSignedInSessionRepository,
  PuniSsoConnectionRepository,
  PuniSsoConnectionSettings,
} from '@puni-monorepo/user-platform-ports';
import { recoverySignInMethod } from '@puni-monorepo/user-platform-domain';
import { PuniStoredRowRefused } from '../failures';
import { optionalText, storedTableOf } from './stored-table';

interface AuthStorage {
  readonly authAdapter: DBAdapter;
}

const connectionRow = type({
  '+': 'delete',
  providerId: 'string',
  organizationId: 'string',
  externalIdClaim: optionalText,
  scimConnection: optionalText,
});
const settingsRow = type({
  '+': 'delete',
  providerId: 'string',
  organizationId: 'string',
  domain: 'string',
  domainVerified: type('boolean | null').pipe((verified) => verified === true),
  issuer: 'string',
  oidcConfig: optionalText,
  samlConfig: optionalText,
});
const oidcConfig = type('string.json.parse').to({
  '+': 'delete',
  clientId: 'string',
  discoveryEndpoint: 'string',
  authorizationEndpoint: 'string',
  tokenEndpoint: 'string',
  jwksEndpoint: 'string',
  'userInfoEndpoint?': 'string',
});
const samlConfig = type('string.json.parse').to({
  '+': 'delete',
  entryPoint: 'string',
  idpMetadata: { '+': 'delete', entityID: 'string' },
});
const accountRow = type({ userId: 'string' });
const certificateRow = type({
  '+': 'delete',
  connection: 'string',
  fingerprint: 'string',
  notAfter: 'Date',
});
const sessionRow = type({
  id: 'string',
  userId: 'string',
  createdAt: 'Date',
  expiresAt: 'Date',
  ssoConnection: optionalText,
  signInMethod: optionalText,
  reauthenticatedAt: type('Date | null').pipe((at) => at ?? undefined),
});
const intentRow = type({
  '+': 'delete',
  id: 'string',
  person: 'string',
  session: optionalText,
  connection: 'string',
  authnRequestId: optionalText,
  createdAt: 'Date',
  expiresAt: 'Date',
});

function readConfig<Config>(
  readRow: (stored: unknown) => Config | type.errors,
  stored: string,
): Config {
  const config = readRow(stored);
  if (!(config instanceof type.errors)) return config;
  const problems = [...config].map(({ path, expected }) => `${path.join('.')} must be ${expected}`);
  throw new PuniStoredRowRefused({ details: { table: 'ssoProvider', problems } });
}

function settingsOf(row: typeof settingsRow.infer): PuniSsoConnectionSettings {
  const { providerId: id, organizationId: organization, domain, domainVerified, issuer } = row;
  const connection = { id, organization, domain, domainVerified };
  if (row.samlConfig !== undefined) {
    const { entryPoint, idpMetadata } = readConfig(samlConfig, row.samlConfig);
    const identity = { entityId: idpMetadata.entityID, signInUrl: entryPoint };
    return { ...connection, protocol: 'saml', identity };
  }
  const { discoveryEndpoint, ...config } = readConfig(oidcConfig, row.oidcConfig ?? '');
  const identity = { ...config, issuer, discoveryUrl: discoveryEndpoint };
  return { ...connection, protocol: 'oidc', identity };
}

/** A connection's id is better-auth's `providerId`, which accounts and callback URLs name. */
export function createSsoConnectionRepository({
  authAdapter,
}: AuthStorage): PuniSsoConnectionRepository {
  const connections = storedTableOf({
    authAdapter,
    table: 'ssoProvider',
    readRow: connectionRow,
  });
  const settings = storedTableOf({ authAdapter, table: 'ssoProvider', readRow: settingsRow });
  return {
    async byId(id) {
      const row = await connections.find({ providerId: id });
      if (row === undefined) return undefined;
      const { providerId, organizationId: organization, externalIdClaim, scimConnection } = row;
      return { id: providerId, organization, externalIdClaim, scimConnection };
    },
    async settingsOf(id) {
      const row = await settings.find({ providerId: id });
      return row && settingsOf(row);
    },
    idsOfOrganization: async (organization) =>
      (await connections.list({ organizationId: organization }))
        .map(({ providerId }) => providerId)
        .sort(),
    countOfPerson: async (person) => (await connections.list({ userId: person })).length,
    // It changes nothing, but holds the row, which the SSO plugin takes by the same update.
    lock: (id) => connections.replace({ providerId: id }, { providerId: id }),
    pairScim: (id, { scimConnection, externalIdClaim }) =>
      connections.replace({ providerId: id }, { scimConnection, externalIdClaim }),
    remove: (id) => connections.remove({ providerId: id }),
    markDomainVerified: (id) => connections.replace({ providerId: id }, { domainVerified: true }),
    async markDomainVerifiedAt({ organization, domain }) {
      const key = { organizationId: organization, domain };
      await connections.replaceMatching(key, { domainVerified: true });
    },
    async markDomainUnverifiedAt({ organization, domain }) {
      const key = { organizationId: organization, domain };
      await connections.replaceMatching(key, { domainVerified: false });
    },
  };
}

export function createLinkedIdentityRepository({
  authAdapter,
}: AuthStorage): PuniLinkedIdentityRepository {
  const accounts = storedTableOf({ authAdapter, table: 'account', readRow: accountRow });
  return {
    personOf: async ({ connection, subject }) =>
      (await accounts.find({ providerId: connection, accountId: subject }))?.userId,
    peopleOfConnection: async (connection) => [
      ...new Set((await accounts.list({ providerId: connection })).map(({ userId }) => userId)),
    ],
    async unlinkConnection(connection) {
      const adapter = await getCurrentAdapter(authAdapter);
      const where = [{ field: 'providerId', value: connection }];
      return adapter.deleteMany({ model: 'account', where });
    },
  };
}

export function createIdpCertificateRepository({
  authAdapter,
}: AuthStorage): PuniIdpCertificateRepository {
  const table = 'idp_certificate';
  const certificates = storedTableOf({ authAdapter, table, readRow: certificateRow });
  return {
    ofConnection: async (connection) =>
      [...(await certificates.list({ connection }))].sort(
        (one, other) => one.notAfter.getTime() - other.notAfter.getTime(),
      ),
    async replaceOfConnection(connection, kept) {
      await certificates.remove({ connection });
      for (const { fingerprint, notAfter } of kept) {
        await certificates.add({ connection, fingerprint, notAfter });
      }
    },
    removeOfConnection: (connection) => certificates.remove({ connection }),
    endingBy: (by) => certificates.listWhere([{ field: 'notAfter', operator: 'lte', value: by }]),
  };
}

export function createScimLinkRepository({ authAdapter }: AuthStorage): PuniScimLinkRepository {
  return {
    async acquire({ scimConnection: connectionId, externalId }) {
      const database = await getCurrentAdapter(authAdapter);
      try {
        const link = await acquireActiveSCIMUserLink({ connectionId, externalId }, { database });
        return link === null
          ? { outcome: 'missing' }
          : { outcome: 'acquired', person: link.userId };
      } catch (cause) {
        // The plugin says in no other way that a SCIM request came in between.
        if (isAPIError(cause) && cause.status === 'CONFLICT') return { outcome: 'changed' };
        throw cause;
      }
    },
  };
}

/** better-auth's sessions, with the time of the sign-in that made each. */
export function createSessionRepository({
  authAdapter,
}: AuthStorage): PuniSessionRepository &
  PuniSignedInSessionRepository &
  PuniSessionStampRepository {
  const sessions = storedTableOf({ authAdapter, table: 'session', readRow: sessionRow });
  const signedInSessionOf = async (id: string) => {
    const row = await sessions.find({ id });
    if (row === undefined) return undefined;
    const { userId: person, createdAt: signedInAt, expiresAt, ssoConnection } = row;
    const { reauthenticatedAt } = row;
    const recovery = row.signInMethod === recoverySignInMethod && { isForRecovery: true };
    const session = { id: row.id, person, signedInAt, expiresAt, ssoConnection, reauthenticatedAt };
    return { ...session, ...recovery };
  };
  return {
    async byId(id) {
      const found = await signedInSessionOf(id);
      if (found === undefined) return undefined;
      const { person, expiresAt, ssoConnection, reauthenticatedAt, isForRecovery } = found;
      const recovery = isForRecovery === true && { isForRecovery };
      return { id, person, expiresAt, ssoConnection, reauthenticatedAt, ...recovery };
    },
    signedInSessionOf,
    async markReauthenticated({ id, at }) {
      const changed = await sessions.replaceMatching({ id }, { reauthenticatedAt: at });
      return changed === 1 ? 'marked' : 'ended';
    },
  };
}

export function createLinkIntentRepository({ authAdapter }: AuthStorage): PuniLinkIntentRepository {
  const table = 'link_intent';
  const intents = storedTableOf({ authAdapter, table, readRow: intentRow });
  return {
    add: ({ authnRequest, ...intent }) => intents.add({ ...intent, authnRequestId: authnRequest }),
    async byId(id) {
      const row = await intents.find({ id });
      if (row === undefined) return undefined;
      const { authnRequestId: authnRequest, ...intent } = row;
      return { ...intent, authnRequest };
    },
    remove: (id) => intents.remove({ id }),
    async recordAuthnRequest({ id, authnRequest }) {
      const adapter = await getCurrentAdapter(authAdapter);
      const where = [{ field: 'id', value: id }];
      const update = { authnRequestId: authnRequest };
      const changed = await adapter.updateMany({ model: table, where, update });
      return changed === 1 ? 'recorded' : 'ended';
    },
    async spend({ id, connection, now }) {
      const adapter = await getCurrentAdapter(authAdapter);
      const removed = await adapter.deleteMany({
        model: table,
        where: [
          { field: 'id', value: id },
          { field: 'connection', value: connection },
          { field: 'expiresAt', operator: 'gt', value: now },
        ],
      });
      return removed === 1 ? 'spent' : 'ended';
    },
  };
}
