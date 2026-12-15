import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import {
  decide,
  effectiveGrantOf,
  grantKindOf,
  isIdleLapsed,
  type PuniAccessContext,
  type PuniDecision,
  type PuniGrant,
  type PuniOrganizationRole,
  type PuniPermission,
  type PuniTarget,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniAccessTokenClaims,
  PuniClock,
  PuniGrantFamilyRepository,
  PuniGrantRepository,
  PuniIntrospection,
  PuniMembershipRepository,
  PuniSessionRepository,
  PuniSubjectTokenVerifier,
} from '@puni-monorepo/user-platform-ports';
import { PuniGrantUnjudgeable } from './failures';

export interface PuniIntrospectionPorts {
  readonly clock: PuniClock;
  readonly subjectTokens: PuniSubjectTokenVerifier;
  readonly grants: Pick<PuniGrantRepository, 'byId' | 'ancestorsOf'>;
  readonly grantFamilies: PuniGrantFamilyRepository;
  readonly sessions: PuniSessionRepository;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
  /** The catalogue's, until another check of roles takes its place behind the same decide. */
  readonly permissionsOfRole: (role: PuniOrganizationRole) => readonly PuniPermission[];
  /** The client of the resource server that `audience` names, if one is configured. */
  readonly audienceClientOf: (audience: string) => string | undefined;
}

export type PuniIntrospectionAnswer =
  | { readonly introspection: PuniIntrospection; readonly decision?: PuniDecision | undefined }
  | { readonly refusal: PuniNamedErrorBody };

interface PuniAskedAction {
  readonly permission: PuniPermission;
  readonly target: PuniTarget;
}

const inactive = { introspection: { active: false } } as const;

function isLive(grant: PuniGrant, now: Date): boolean {
  return grant.state === 'active' && now < grant.expiresAt && !isIdleLapsed(grant, now);
}

/**
 * What decide judges `grant` by, while the grant and each ancestor live, its person is a member of
 * its organization, and the session of a grant of the person themself lives.
 */
export async function accessContextOf(
  ports: PuniIntrospectionPorts,
  grant: PuniGrant,
): Promise<PuniAccessContext | undefined> {
  const now = ports.clock.now();
  if (!isLive(grant, now)) return undefined;
  const ancestors = await ports.grants.ancestorsOf(grant.id);
  if (!ancestors.every((ancestor) => isLive(ancestor, now))) return undefined;
  if (grantKindOf(grant.kind).value?.principalKind === 'user') {
    const session =
      grant.session === undefined ? undefined : await ports.sessions.byId(grant.session);
    if (session === undefined || session.expiresAt <= now) return undefined;
  }
  const { organization, person } = grant;
  const membership = await ports.memberships.byKey({ organization, person });
  if (membership === undefined) return undefined;
  return { grant, ancestors, rolePermissions: ports.permissionsOfRole(membership.role) };
}

/**
 * A bearer token is of the family it names. A bound token is of every family of its grant and key,
 * as a replay ends them together.
 */
async function familyStateOf(
  { grantFamilies }: PuniIntrospectionPorts,
  { puni_grant: grant, puni_family: named, cnf }: PuniAccessTokenClaims,
): Promise<'active' | 'revoked' | undefined> {
  const families = (await grantFamilies.familiesOfGrant(grant)).filter(({ id, keyThumbprint }) =>
    cnf === undefined ? id === named : keyThumbprint === cnf.jkt,
  );
  if (families.length === 0) return undefined;
  return families.some(({ state }) => state === 'revoked') ? 'revoked' : 'active';
}

/**
 * RFC 7662 for auth's own access tokens, answered only to the client of the token's audience. A
 * token auth's keys do not prove is inactive. So is one whose grant, or an ancestor of it, is
 * revoked, ended or idle, whose person is no member of the grant's organization, whose self grant's
 * session has ended, or whose refresh family a replay revoked, since a resource server must not
 * have to know which of these to check. An active answer gives the grant's chain and version, the
 * family's state, and the effective permissions and targets, which the role the person holds now
 * bounds, so a resource server only matches what it is asked against them, or names an `action`
 * that decide judges here.
 */
export async function introspect(
  ports: PuniIntrospectionPorts,
  {
    token,
    client,
    action,
  }: { readonly token: string; readonly client: string; readonly action?: PuniAskedAction },
): Promise<PuniIntrospectionAnswer> {
  const claims = await ports.subjectTokens.claimsOf(token);
  if (claims === undefined) return inactive;
  if (ports.audienceClientOf(claims.aud) !== client) {
    const description = `the token is for ${claims.aud}, and only its client introspects it, not ${client}`;
    return { refusal: { error: 'access_denied', error_description: description } };
  }
  const grant = await ports.grants.byId(claims.puni_grant);
  const context = grant && (await accessContextOf(ports, grant));
  if (grant === undefined || context === undefined) return inactive;
  const family = await familyStateOf(ports, claims);
  if (family === 'revoked') return inactive;
  const effective = effectiveGrantOf(context);
  if (effective.value === undefined) {
    throw new PuniGrantUnjudgeable({ details: { grant: grant.id, problem: effective.problem } });
  }
  const { id, kind, state, person, organization, version, expiresAt } = grant;
  return {
    introspection: {
      active: true,
      sub: claims.sub,
      subProfile: claims.sub_profile,
      grant: {
        id,
        kind,
        state,
        person,
        organization,
        version,
        expiresAt,
        chain: context.ancestors.map((ancestor) => ancestor.id),
      },
      family: family && { state: family },
      effective: effective.value,
    },
    decision: action && decide(context, action.permission, action.target),
  };
}
