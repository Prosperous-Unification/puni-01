import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import { mayManageScim } from '@puni-monorepo/user-platform-domain';
import type {
  PuniIssuedScimCredential,
  PuniLockPort,
  PuniMembershipRepository,
  PuniScimConnection,
  PuniScimConnectionCatalog,
  PuniSsoConnectionRepository,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { type PuniActivityLogPorts, recordActivity } from './activity-log';
import { admitBySelfGrant, type PuniLiveSelfGrantPorts } from './selection';

export interface PuniScimManagementPorts extends PuniActivityLogPorts, PuniLiveSelfGrantPorts {
  readonly transactionRunner: PuniTransactionRunner;
  readonly locks: PuniLockPort;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  readonly scimConnections: PuniScimConnectionCatalog;
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'byId' | 'lock' | 'pairScim'>;
}

interface PuniScimActor {
  readonly organization: string;
  readonly person: string;
  readonly session: string;
}

type PuniScimConnectionKey = PuniScimActor & { readonly connection: string };

type PuniRefused = { readonly refusal: PuniNamedErrorBody };

type PuniRefusalName =
  | 'not-permitted'
  | 'self-grant-required'
  | 'scim-connection-not-found'
  | 'scim-connection-inactive'
  | 'sso-connection-not-found';

const refusals: Readonly<Record<PuniRefusalName, string>> = {
  'not-permitted': 'only an owner or an admin of the organization manages its SCIM connections',
  'self-grant-required': 'this needs a live self grant for the organization: select it first',
  'scim-connection-not-found': 'the organization has no such SCIM connection',
  'scim-connection-inactive': 'the SCIM connection is decommissioned or being decommissioned',
  'sso-connection-not-found': 'the organization has no such SSO connection',
};

function refuse(name: PuniRefusalName): PuniRefused {
  return { refusal: { error: name, error_description: refusals[name] } };
}

/** How long a token a connection issues is good for; rotating issues the next. */
const credentialLifetimeMs = 365 * 24 * 60 * 60 * 1000;

/** Why the person may not manage the organization's directory, read under its lock. */
async function actorRefusal(
  ports: PuniScimManagementPorts,
  { organization, person, session }: PuniScimActor,
): Promise<PuniRefused | undefined> {
  const grant = await admitBySelfGrant(ports, { session, organization });
  if (grant?.person !== person) return refuse('self-grant-required');
  const member = await ports.memberships.byKey({ organization, person });
  return mayManageScim(member?.role) ? undefined : refuse('not-permitted');
}

function log(
  ports: PuniScimManagementPorts,
  { organization, person, session }: PuniScimActor,
  { connection, action, summary }: Record<'connection' | 'action' | 'summary', string>,
) {
  const actor = { kind: 'person', id: person } as const;
  const target = `scim-connection:${connection}`;
  return recordActivity(ports, { organization, actor, session, action, target, summary });
}

const expiryOf = (ports: PuniScimManagementPorts) =>
  new Date(ports.clock.now().getTime() + credentialLifetimeMs);

/**
 * Makes a SCIM connection whose directory provisions the people and groups of `organization`, and
 * its first bearer token, which the answer holds once: the catalog keeps a keyed digest of it. Only
 * an owner or an admin with a live self grant there may, read under `organization:<id>`, which
 * rotating and decommissioning take too before they read the connection.
 */
export function createScimConnection(
  ports: PuniScimManagementPorts,
  actor: PuniScimActor,
): Promise<{ readonly issued: PuniIssuedScimCredential } | PuniRefused> {
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${actor.organization}`);
    const refusal = await actorRefusal(ports, actor);
    if (refusal !== undefined) return refusal;
    const issued = await ports.scimConnections.create({
      organization: actor.organization,
      actor: actor.person,
      expiresAt: expiryOf(ports),
    });
    const { connection } = issued;
    await log(ports, actor, { connection, action: 'scim-connection.create', summary: 'created' });
    return { issued };
  });
}

export function listScimConnections(
  ports: PuniScimManagementPorts,
  actor: PuniScimActor,
): Promise<{ readonly connections: readonly PuniScimConnection[] } | PuniRefused> {
  return ports.transactionRunner.run(async () => {
    const refusal = await actorRefusal(ports, actor);
    if (refusal !== undefined) return refusal;
    return { connections: await ports.scimConnections.ofOrganization(actor.organization) };
  });
}

/** Issues the connection's next token and revokes the ones it had, so only the new one is good. */
export function rotateScimCredential(
  ports: PuniScimManagementPorts,
  asked: PuniScimConnectionKey,
): Promise<{ readonly issued: PuniIssuedScimCredential } | PuniRefused> {
  const { organization, connection, person } = asked;
  return ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    const refusal = await actorRefusal(ports, asked);
    if (refusal !== undefined) return refusal;
    const found = await ports.scimConnections.byKey({ organization, connection });
    if (found === undefined) return refuse('scim-connection-not-found');
    if (found.state !== 'active') return refuse('scim-connection-inactive');
    const expiresAt = expiryOf(ports);
    const key = { organization, connection, actor: person };
    const issued = await ports.scimConnections.issue({ ...key, expiresAt });
    for (const { id, state } of found.credentials) {
      if (state === 'active') await ports.scimConnections.revoke({ ...key, credential: id });
    }
    const summary = 'issued a new token and revoked the earlier ones';
    await log(ports, asked, { connection, action: 'scim-connection.rotate', summary });
    return { issued };
  });
}

/**
 * Checks and logs it under `organization:<id>`, and then has the catalog decommission it outside
 * any transaction: its runs take the connection's rows before they reconcile each person.
 */
export async function decommissionScimConnection(
  ports: PuniScimManagementPorts,
  asked: PuniScimConnectionKey,
): Promise<{ readonly state: 'decommissioning' | 'decommissioned' } | PuniRefused> {
  const { organization, connection, person } = asked;
  const refusal = await ports.transactionRunner.run(async () => {
    await ports.locks.lock(`organization:${organization}`);
    const refused = await actorRefusal(ports, asked);
    if (refused !== undefined) return refused;
    const found = await ports.scimConnections.byKey({ organization, connection });
    if (found === undefined) return refuse('scim-connection-not-found');
    const summary = 'began to decommission it';
    await log(ports, asked, { connection, action: 'scim-connection.decommission', summary });
    return undefined;
  });
  if (refusal !== undefined) return refusal;
  const done = await ports.scimConnections.decommission({
    organization,
    connection,
    actor: person,
  });
  return { state: done === 'complete' ? 'decommissioned' : 'decommissioning' };
}

/**
 * Has `ssoConnection` sign in whom the directory of `scimConnection` provisioned, by the claim that
 * holds its `externalId`. It takes the SSO connection's row before `organization:<id>`, as a sign-in
 * through it holds that row and then reads the organization.
 */
export async function pairScimConnection(
  ports: PuniScimManagementPorts,
  asked: PuniScimConnectionKey & {
    readonly ssoConnection: string;
    readonly externalIdClaim: string;
  },
): Promise<{ readonly paired: string } | PuniRefused> {
  const { organization, connection, ssoConnection, externalIdClaim } = asked;
  const isOwn = async () => (await ports.ssoConnections.byId(ssoConnection))?.organization;
  if ((await isOwn()) !== organization) return refuse('sso-connection-not-found');
  return ports.transactionRunner.run(async () => {
    await ports.ssoConnections.lock(ssoConnection);
    await ports.locks.lock(`organization:${organization}`);
    const refusal = await actorRefusal(ports, asked);
    if (refusal !== undefined) return refusal;
    if ((await isOwn()) !== organization) return refuse('sso-connection-not-found');
    const found = await ports.scimConnections.byKey({ organization, connection });
    if (found === undefined) return refuse('scim-connection-not-found');
    if (found.state !== 'active') return refuse('scim-connection-inactive');
    await ports.ssoConnections.pairScim(ssoConnection, {
      scimConnection: connection,
      externalIdClaim,
    });
    const summary = `paired with the SSO connection ${ssoConnection} by the claim ${externalIdClaim}`;
    await log(ports, asked, { connection, action: 'scim-connection.pair', summary });
    return { paired: ssoConnection };
  });
}
