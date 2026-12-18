import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import {
  grantKindOf,
  isIdleLapsed,
  type PuniGrant,
  subProfileOf,
} from '@puni-monorepo/user-platform-domain';
import type { PuniClock, PuniTokenSigner } from '@puni-monorepo/user-platform-ports';

const accessTokenSeconds = 300;

export interface PuniMintPorts {
  readonly tokenSigner: PuniTokenSigner;
  readonly clock: PuniClock;
  readonly issuer: string;
}

export interface PuniMintedToken {
  readonly token: string;
  readonly expiresIn: number;
}

/**
 * The one place an access token is made, so the one place that decides whom it names: `sub` and
 * `sub_profile` come from `grant` and its kind, never from the request. A token lasts five minutes
 * and never past its grant; a revoked, ended or idle grant, an audience the grant does not name and
 * an unknown kind mint nothing, with a problem that says which. A token of a bearer refresh family
 * names it, by which introspection judges the token.
 */
export async function mint(
  { tokenSigner, clock, issuer }: PuniMintPorts,
  grant: PuniGrant,
  {
    resource,
    keyThumbprint,
    family,
  }: { readonly resource: string; readonly keyThumbprint?: string; readonly family?: string },
): Promise<PuniValueOrProblem<PuniMintedToken>> {
  const { value: kind, problem } = grantKindOf(grant.kind);
  if (kind === undefined) return { problem };
  const now = Math.floor(clock.now().getTime() / 1000);
  const ends = Math.floor(grant.expiresAt.getTime() / 1000);
  if (grant.state !== 'active') return { problem: `the grant ${grant.id} is revoked` };
  if (ends <= now) return { problem: `the grant ${grant.id} has ended` };
  if (isIdleLapsed(grant, clock.now())) {
    return { problem: `the grant ${grant.id} lapsed for want of use` };
  }
  if (resource !== grant.audience) {
    return { problem: `the grant ${grant.id} is for another resource than ${resource}` };
  }
  const isAgent = kind.principalKind === 'ai_agent';
  const sub = isAgent ? grant.agent : grant.person;
  if (sub === undefined) return { problem: `the grant ${grant.id} names no agent` };
  const exp = Math.min(now + accessTokenSeconds, ends);
  const token = await tokenSigner.sign({
    iss: issuer,
    sub,
    sub_profile: subProfileOf(kind.principalKind),
    aud: resource,
    iat: now,
    exp,
    scope: grant.scopes.join(' '),
    client_id: grant.client,
    org_id: grant.organization,
    puni_grant: grant.id,
    puni_fence: grant.version,
    puni_family: family,
    act: isAgent ? { sub: grant.person } : undefined,
    cnf: keyThumbprint === undefined ? undefined : { jkt: keyThumbprint },
  });
  return { value: { token, expiresIn: exp - now } };
}
