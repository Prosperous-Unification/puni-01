import { type } from 'arktype';
import { createLocalJWKSet, errors, type JSONWebKeySet, jwtVerify } from 'jose';
import type { PuniGrantId } from '@puni-monorepo/user-platform-domain';
import type { PuniSubjectTokenVerifier } from '@puni-monorepo/user-platform-ports';

const grantId = type('string').narrow(
  (id, context): id is PuniGrantId => id.startsWith('grant_') || context.mustBe('a grant id'),
);

/**
 * The claims `mint` writes, as far as an exchange reads them. An optional one may be given as
 * undefined, as `mint` gives it to the signer, which leaves it out of the token.
 */
export const accessTokenClaims = type({
  '+': 'delete',
  iss: 'string',
  sub: 'string',
  sub_profile: "'user' | 'ai_agent'",
  aud: 'string',
  iat: 'number',
  exp: 'number',
  scope: 'string',
  'client_id?': 'string | undefined',
  org_id: 'string',
  puni_grant: grantId,
  puni_fence: 'number',
  'puni_family?': 'string | undefined',
  'act?': type({ sub: 'string' }).or('undefined'),
  'cnf?': type({ jkt: 'string' }).or('undefined'),
});

/** jose's refusal of a token: a wrong signature, issuer, type or time, or a key it does not know. */
const isRefusedToken = (cause: unknown): boolean => cause instanceof errors.JOSEError;

/** Proves an access token by auth's public keys, which `readKeySet` reads, and by its issuer. */
export function subjectTokensOf(
  readKeySet: () => Promise<JSONWebKeySet>,
  issuer: string,
): PuniSubjectTokenVerifier {
  return {
    async claimsOf(token) {
      try {
        const keys = createLocalJWKSet(await readKeySet());
        const { payload } = await jwtVerify(token, keys, { issuer, typ: 'at+jwt' });
        const claims = accessTokenClaims(payload);
        return claims instanceof type.errors ? undefined : claims;
      } catch (cause) {
        if (isRefusedToken(cause)) return undefined;
        throw cause;
      }
    },
  };
}
