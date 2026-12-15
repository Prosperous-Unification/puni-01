import { randomUUID } from 'node:crypto';
import type { SCIMManagedConnection, SCIMManagedCredential } from '@better-auth/scim';
import { isAPIError } from 'better-auth/api';
import type { PuniScimTokenBody } from '@puni-monorepo/user-platform-contracts';
import {
  createScimConnection,
  decommissionScimConnection,
  listScimConnections,
  pairScimConnection,
  type PuniScimManagementPorts,
  rotateScimCredential,
} from '@puni-monorepo/user-platform-organizations';
import type {
  PuniIssuedScimCredential,
  PuniScimConnection,
  PuniScimConnectionCatalog,
} from '@puni-monorepo/user-platform-ports';
import { isDeadlock } from '@puni-monorepo/user-platform-store';
import type { PuniAuth } from './better-auth';
import { PuniScimDecommissionDeadlocked } from './failures';
import { readSessionOf } from './sso-requests';
import type { PuniScimConnectionRequests } from './transport/scim-routes';

/** A directory both provisions people and groups and reads them back. */
const scopes = [
  'scim.users.read',
  'scim.users.write',
  'scim.groups.read',
  'scim.groups.write',
] as const;

/** Each run of a decommissioning that PostgreSQL ends as a deadlock is called again, this often. */
const decommissionAttempts = 5;

function issuedOf({
  connection,
  credential,
  token,
}: {
  readonly connection: SCIMManagedConnection;
  readonly credential: SCIMManagedCredential;
  readonly token: string;
}): PuniIssuedScimCredential {
  const { credentialId, expiresAt } = credential;
  return { connection: connection.connectionId, credential: credentialId, token, expiresAt };
}

function connectionOf(
  connection: SCIMManagedConnection,
  credentials: readonly SCIMManagedCredential[],
): PuniScimConnection {
  return {
    id: connection.connectionId,
    organization: connection.provisioningDomainId,
    state: connection.status,
    credentials: credentials.map(({ credentialId: id, status: state, expiresAt }) => ({
      id,
      state,
      expiresAt,
    })),
  };
}

/**
 * The SCIM plugin's server-only endpoints of managed connections, which read and write through the
 * running transaction (checked on @better-auth/scim 1.7.30); its decommissioning runs its own.
 */
function scimCatalogOf(auth: PuniAuth): PuniScimConnectionCatalog {
  const byKey: PuniScimConnectionCatalog['byKey'] = async ({ organization, connection }) => {
    const body = { connectionId: connection, provisioningDomainId: organization };
    try {
      const found = await auth.api.getSCIMManagedConnection({ body });
      return connectionOf(found.connection, found.credentials);
    } catch (cause) {
      if (isAPIError(cause) && cause.status === 'NOT_FOUND') return undefined;
      throw cause;
    }
  };
  const decommission = async (
    asked: Parameters<PuniScimConnectionCatalog['decommission']>[0],
    attempt = 1,
  ): Promise<'complete' | 'reconciling'> => {
    const { organization, connection, actor } = asked;
    const body = { connectionId: connection, provisioningDomainId: organization, actorId: actor };
    try {
      return (await auth.api.decommissionSCIMManagedConnection({ body })).decommission.status;
    } catch (cause) {
      if (!isDeadlock(cause)) throw cause;
      if (attempt >= decommissionAttempts) {
        const details = { connection, attempts: decommissionAttempts };
        throw new PuniScimDecommissionDeadlocked({ details });
      }
    }
    return decommission(asked, attempt + 1);
  };
  return {
    async create({ organization, actor, expiresAt }) {
      const body = {
        creationRequestId: randomUUID(),
        provisioningDomainId: organization,
        actorId: actor,
        scopes: [...scopes],
        expiresAt,
      };
      return issuedOf(await auth.api.createSCIMManagedConnection({ body }));
    },
    async ofOrganization(organization) {
      const body = { provisioningDomainId: organization };
      const { connections } = await auth.api.listSCIMManagedConnections({ body });
      const found: PuniScimConnection[] = [];
      for (const { connectionId: connection } of connections) {
        const one = await byKey({ organization, connection });
        if (one !== undefined) found.push(one);
      }
      return found;
    },
    byKey,
    async issue({ organization, connection, actor, expiresAt }) {
      const body = {
        connectionId: connection,
        provisioningDomainId: organization,
        actorId: actor,
        scopes: [...scopes],
        expiresAt,
      };
      return issuedOf(await auth.api.rotateSCIMManagedCredential({ body }));
    },
    async revoke({ organization, connection, credential, actor }) {
      const body = {
        connectionId: connection,
        provisioningDomainId: organization,
        credentialId: credential,
        actorId: actor,
      };
      await auth.api.revokeSCIMManagedCredential({ body });
    },
    decommission: (asked) => decommission(asked),
  };
}

const tokenBodyOf = ({ expiresAt, ...issued }: PuniIssuedScimCredential): PuniScimTokenBody => ({
  ...issued,
  expiresAt: expiresAt.toISOString(),
});

export function scimConnectionRequestsOf(
  auth: PuniAuth,
  membershipPorts: Omit<PuniScimManagementPorts, 'scimConnections'>,
): PuniScimConnectionRequests {
  const ports = { ...membershipPorts, scimConnections: scimCatalogOf(auth) };
  return {
    isTrusted: async (address) =>
      (await auth.$context).isTrustedOrigin(address, { allowRelativePaths: true }),
    async readSession(headers) {
      const found = await readSessionOf(auth, headers);
      return found && { person: found.person, session: found.id, headers };
    },
    async createConnection({ person, session }, organization) {
      const answer = await createScimConnection(ports, { organization, person, session });
      return 'refusal' in answer ? answer : { issued: tokenBodyOf(answer.issued) };
    },
    async listConnections({ person, session }, organization) {
      const answer = await listScimConnections(ports, { organization, person, session });
      if ('refusal' in answer) return answer;
      const connections = answer.connections.map(({ id, state, credentials }) => ({
        id,
        state,
        credentials: credentials.map((credential) => ({
          ...credential,
          expiresAt: credential.expiresAt.toISOString(),
        })),
      }));
      return { connections };
    },
    async rotateCredential({ person, session }, key) {
      const answer = await rotateScimCredential(ports, { ...key, person, session });
      return 'refusal' in answer ? answer : { issued: tokenBodyOf(answer.issued) };
    },
    decommissionConnection: ({ person, session }, key) =>
      decommissionScimConnection(ports, { ...key, person, session }),
    pairConnection: ({ person, session }, { scimConnection, ...asked }) =>
      pairScimConnection(ports, { ...asked, connection: scimConnection, person, session }),
  };
}
