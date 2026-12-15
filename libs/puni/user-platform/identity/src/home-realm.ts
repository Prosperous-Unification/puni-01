import type { PuniHomeRealmBody } from '@puni-monorepo/user-platform-contracts';
import type { PuniSsoConnectionRepository } from '@puni-monorepo/user-platform-ports';
import { type PuniEnforcementScopePorts, rolloutAtDomainOf } from './enforcement-scope';

export interface PuniHomeRealmPorts extends PuniEnforcementScopePorts {
  readonly ssoConnections: Pick<PuniSsoConnectionRepository, 'byId'>;
}

const anyWayIn: PuniHomeRealmBody = { signIn: 'any' };

/**
 * Where an email-first sign-in for `address` goes: to the identity provider of the organization that
 * holds its domain verified, through the one connection its admin named for discovery there, while
 * that organization's rollout is available or enforced; anywhere else, to every other way in. It
 * reads nothing of the people, so a known and an unknown address at one domain answer alike, in
 * shape and in time.
 */
export async function lookUpHomeRealm(
  ports: PuniHomeRealmPorts,
  address: string,
): Promise<PuniHomeRealmBody> {
  const rollout = await rolloutAtDomainOf(ports, address);
  const connection = rollout?.claim.discoveryConnection;
  if (rollout === undefined || connection === undefined) return anyWayIn;
  const found = await ports.ssoConnections.byId(connection);
  if (found?.organization !== rollout.claim.organization) return anyWayIn;
  return { signIn: 'sso', connection, rollout: rollout.state };
}

/**
 * The connection by which the link-only sign-in links the account of `address`: the one named for
 * discovery at its domain, whose organization enforces SSO there. Nothing where none is left to it.
 */
export async function linkOnlyConnectionOf(
  ports: PuniHomeRealmPorts,
  address: string,
): Promise<string | undefined> {
  const realm = await lookUpHomeRealm(ports, address);
  return realm.signIn === 'sso' && realm.rollout === 'enforced' ? realm.connection : undefined;
}
