import type {
  PuniTokenRequest,
  PuniTokenResponseBody,
} from '@puni-monorepo/user-platform-contracts';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import type { PuniRefreshFamily } from '@puni-monorepo/user-platform-ports';
import type { PuniGrantContext } from './grant-context';
import { mint } from './mint';
import { refuse } from './refusal';

/** The resource asked for, which must be the grant's own; absent, the grant's. */
export function resourceOf({ resource }: PuniTokenRequest, grant: PuniGrant): string {
  if (resource === undefined || resource === grant.audience) return grant.audience;
  return refuse('invalid_target', 'requested resource not authorized');
}

/** An access token of `grant` that names `family`, and a new refresh token of it. */
export async function issueTokens(
  context: PuniGrantContext,
  grant: PuniGrant,
  resource: string,
  family: PuniRefreshFamily,
): Promise<PuniTokenResponseBody> {
  const minted = await mint(context, grant, { resource, family: family.id });
  if (minted.value === undefined) return refuse('invalid_grant', minted.problem);
  return {
    access_token: minted.value.token,
    token_type: 'Bearer',
    expires_in: minted.value.expiresIn,
    refresh_token: await context.refreshTokens.issue(family.id, grant.expiresAt),
    scope: grant.scopes.join(' '),
  };
}

/** Rotates a refresh token: it is spent by one conditional write, so of two uses one rotates. */
export async function refresh(
  context: PuniGrantContext,
  request: PuniTokenRequest,
): Promise<PuniTokenResponseBody> {
  const { refresh_token: token } = request;
  if (token === undefined) return refuse('invalid_request', 'refresh_token is required');
  const family = await context.refreshTokens.spend(token, context.clock.now());
  const grant = family?.state === 'active' ? await context.grants.byId(family.grant) : undefined;
  if (family === undefined || grant?.client !== context.client) {
    return refuse('invalid_grant', 'invalid refresh token');
  }
  const asked = request.scope?.split(' ').filter((scope) => scope !== '') ?? [];
  // RFC 6749 6. The refusal rolls the spend back, so the token is still good for a right retry.
  if (asked.some((scope) => !grant.scopes.includes(scope))) {
    return refuse('invalid_scope', 'the requested scope exceeds the grant');
  }
  return issueTokens(context, grant, resourceOf(request, grant), family);
}
