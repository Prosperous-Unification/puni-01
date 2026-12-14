import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import {
  emailDomainOf,
  isWithinConfinement,
  type PuniSsoConfinement,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniDomainClaimRepository,
  PuniPersonRepository,
  PuniSession,
  PuniSessionRepository,
  PuniSsoConnectionRepository,
} from '@puni-monorepo/user-platform-ports';

interface PuniSelfGrantPorts {
  readonly sessions: PuniSessionRepository;
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'byId'>;
}

export interface PuniAccountChangePorts extends PuniSelfGrantPorts {
  readonly people: Pick<PuniPersonRepository, 'byId'>;
  readonly domainClaims: Pick<PuniDomainClaimRepository, 'verifiedClaimOf'>;
}

/** Of a request whose session is gone, or ended under way. */
export const sessionEnded: PuniNamedErrorBody = {
  error: 'session-required',
  error_description: 'the session has ended',
};

async function confinementOf(
  { ssoConnections }: PuniSelfGrantPorts,
  { ssoConnection }: PuniSession,
): Promise<PuniSsoConfinement | undefined> {
  if (ssoConnection === undefined) return undefined;
  return { organization: (await ssoConnections.byId(ssoConnection))?.organization };
}

async function domainHolderOf(
  { people, domainClaims }: PuniAccountChangePorts,
  person: string,
): Promise<string | undefined> {
  const domain = emailDomainOf((await people.byId(person))?.email ?? '');
  return domain === undefined
    ? undefined
    : (await domainClaims.verifiedClaimOf(domain))?.organization;
}

/** Why the session may take no self grant in `organization`; its membership there is another question. */
export async function selfGrantRefusal(
  ports: PuniSelfGrantPorts,
  { session, organization }: { readonly session: string; readonly organization: string },
): Promise<PuniNamedErrorBody | undefined> {
  const found = await ports.sessions.byId(session);
  if (found === undefined) return sessionEnded;
  if (isWithinConfinement(await confinementOf(ports, found), organization)) return undefined;
  return {
    error: 'sso-session-confined',
    error_description:
      "this session was made by another organization's identity provider: sign in another way",
  };
}

/** Why the session may change nothing of its person's account, or start to. */
export async function accountChangeRefusal(
  ports: PuniAccountChangePorts,
  session: string,
): Promise<PuniNamedErrorBody | undefined> {
  const found = await ports.sessions.byId(session);
  if (found === undefined) return sessionEnded;
  const confinement = await confinementOf(ports, found);
  if (confinement === undefined) return undefined;
  if (isWithinConfinement(confinement, await domainHolderOf(ports, found.person))) return undefined;
  return {
    error: 'sso-session-confined',
    error_description:
      "this session was made by an organization's identity provider, which does not hold the domain of the account's email address: sign in another way to change the account",
  };
}
