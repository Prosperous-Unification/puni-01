import type {
  PuniTokenRequest,
  PuniTokenResponseBody,
} from '@puni-monorepo/user-platform-contracts';
import type { PuniAuthorizationCode } from '@puni-monorepo/user-platform-ports';
import type { PuniGrantContext } from './grant-context';
import { issueTokens, resourceOf } from './refresh-token';
import { refuse } from './refusal';

/** Scopes of ID tokens and userinfo, which auth does not make. */
const refusedScopes = new Set(['openid', 'profile', 'email']);

async function challengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return new Uint8Array(digest).toBase64({ alphabet: 'base64url', omitPadding: true });
}

function checkRedirect({ redirectUri }: PuniAuthorizationCode, given: string | undefined): void {
  if (redirectUri === undefined) {
    if (given !== undefined) refuse('invalid_grant', 'redirect_uri mismatch');
    return;
  }
  if (given === undefined) refuse('invalid_request', 'redirect_uri is required');
  if (given !== redirectUri) refuse('invalid_grant', 'redirect_uri mismatch');
}

/** PKCE is required of every client, as oauth-provider requires it where a client does not opt out. */
async function checkVerifier(code: PuniAuthorizationCode, verifier: string | undefined) {
  if (code.codeChallenge === undefined || code.codeChallengeMethod !== 'S256') {
    refuse('invalid_request', 'pkce is required for this client');
  }
  if (verifier === undefined) {
    refuse('invalid_request', 'code_verifier required because PKCE was used in authorization');
  }
  if ((await challengeOf(verifier)) !== code.codeChallenge) {
    refuse('invalid_grant', 'code verification failed');
  }
}

/**
 * Redeems a code of oauth-provider's authorize with the checks of its own token endpoint, in its
 * order, and its texts: the code stays where a check fails, and is spent by one conditional delete,
 * so of two redemptions at once one gets tokens. The code's consent reference names the grant.
 */
export async function redeemCode(
  context: PuniGrantContext,
  request: PuniTokenRequest,
): Promise<PuniTokenResponseBody> {
  const { code: text, code_verifier: verifier, redirect_uri: redirectUri } = request;
  if (text === undefined) return refuse('invalid_request', 'code is required');
  const now = context.clock.now();
  const code = await context.authorizationCodes.byCode(text);
  if (code === undefined || code.expiresAt < now) return refuse('invalid_grant', 'invalid code');
  if (code.client !== context.client) return refuse('invalid_grant', 'invalid client_id');
  checkRedirect(code, redirectUri);
  if (code.scopes.some((scope) => refusedScopes.has(scope))) {
    return refuse(
      'invalid_scope',
      'openid, profile and email are refused: auth makes no ID tokens',
    );
  }
  await checkVerifier(code, verifier);
  const session = await context.sessions.byId(code.session);
  if (session === undefined || session.expiresAt < now) {
    return refuse('invalid_request', 'session no longer exists');
  }
  const reference = code.consentReference;
  const grant =
    reference === undefined
      ? undefined
      : await context.consentedGrants.byConsentReference(reference);
  // A self grant is the organization selection's to make tokens of, never a code's.
  if (
    grant?.authorizedBy !== 'consent' ||
    grant.client !== code.client ||
    grant.person !== code.person
  ) {
    return refuse(
      'invalid_grant',
      'the code names no grant made by consent for its client and person',
    );
  }
  const resource = resourceOf(request, grant);
  if (code.resources.length > 0 && !code.resources.includes(resource)) {
    return refuse('invalid_target', 'requested resource not authorized');
  }
  if ((await context.authorizationCodes.consume(text))?.id !== code.id) {
    return refuse('invalid_grant', 'invalid code');
  }
  const family = await context.refreshTokens.addFamily({ grant: grant.id, codeHash: code.hash });
  return issueTokens(context, grant, resource, family);
}
