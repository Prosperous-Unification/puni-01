import type { PuniHomeRealmBody } from '@puni-monorepo/user-platform-contracts';
import type {
  PuniDomainClaim,
  PuniSsoConnectionRepository,
  PuniSsoConnectionSettings,
} from '@puni-monorepo/user-platform-ports';
import { type PuniEnforcementScopePorts, rolloutAtDomainOf } from './enforcement-scope';

/** Reads of the domain, its organization and its connections; none of the people. */
export interface PuniHomeRealmPorts extends PuniEnforcementScopePorts {
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'byId' | 'idsOfOrganization'> & {
    readonly settingsOf: (
      id: string,
    ) => Promise<
      Pick<PuniSsoConnectionSettings, 'organization' | 'domain' | 'domainVerified'> | undefined
    >;
  };
}

const anyWayIn: PuniHomeRealmBody = { signIn: 'any' };

async function discoveryConnectionOf(
  { ssoConnections }: PuniHomeRealmPorts,
  claim: PuniDomainClaim,
): Promise<string | undefined> {
  const named = claim.discoveryConnection;
  if (named !== undefined) {
    const found = await ssoConnections.byId(named);
    return found?.organization === claim.organization ? named : undefined;
  }
  const active: string[] = [];
  for (const id of await ssoConnections.idsOfOrganization(claim.organization)) {
    const settings = await ssoConnections.settingsOf(id);
    // Per domain, not organization-wide: naming refuses a connection at another domain too.
    if (settings?.domain === claim.domain && settings.domainVerified) active.push(id);
  }
  return active.length === 1 ? active[0] : undefined;
}

/**
 * Where an email-first sign-in for `address` goes: to the identity provider of the organization that
 * holds its domain verified, through the connection its admin named for discovery there or else its
 * only active one there, while that organization's rollout is available or enforced; nowhere, by a
 * named refusal, where it enforces and no one connection is left; anywhere else, to every other way
 * in. It reads nothing of the people, so a known and an unknown address at one domain answer alike,
 * in shape and in time.
 */
export async function lookUpHomeRealm(
  ports: PuniHomeRealmPorts,
  address: string,
): Promise<PuniHomeRealmBody> {
  const rollout = await rolloutAtDomainOf(ports, address);
  if (rollout === undefined) return anyWayIn;
  const connection = await discoveryConnectionOf(ports, rollout.claim);
  if (connection !== undefined) return { signIn: 'sso', connection, rollout: rollout.state };
  if (rollout.state !== 'enforced') return anyWayIn;
  return {
    signIn: 'none',
    error: 'sso-connection-undecided',
    error_description: `the organization that holds ${rollout.claim.domain} lets people there in only through its identity provider, but no one connection is named for it: ask your organization's admin to name one`,
  };
}

/**
 * The connection by which the link-only sign-in links the account of `address`: the one discovery
 * finds at its domain, whose organization enforces SSO there. Nothing where none is left to it.
 */
export async function linkOnlyConnectionOf(
  ports: PuniHomeRealmPorts,
  address: string,
): Promise<string | undefined> {
  const realm = await lookUpHomeRealm(ports, address);
  return realm.signIn === 'sso' && realm.rollout === 'enforced' ? realm.connection : undefined;
}
