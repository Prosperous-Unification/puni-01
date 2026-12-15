import { type } from 'arktype';
import type { AuthContext } from 'better-auth';
import type {
  PuniAuthorizationCode,
  PuniAuthorizationCodeRepository,
} from '@puni-monorepo/user-platform-ports';
import { PuniAuthorizationCodeUnreadable } from './failures';

const resources = type('string | string[]').pipe((given) => [given].flat());

/** The value oauth-provider's authorize stores with a code, as far as auth reads it. */
const storedCode = type({
  type: "'authorization_code'",
  query: {
    client_id: 'string',
    'redirect_uri?': 'string',
    'scope?': 'string',
    'code_challenge?': 'string',
    'code_challenge_method?': "'S256'",
    'resource?': resources,
  },
  sessionId: 'string',
  userId: 'string',
  'referenceId?': 'string',
  'resource?': resources,
});

interface StoredVerification {
  readonly id: string;
  readonly value: string;
  readonly expiresAt: Date;
}

function readCode(row: StoredVerification, hash: string): PuniAuthorizationCode {
  const value = storedCode(JSON.parse(row.value));
  if (value instanceof type.errors) {
    throw new PuniAuthorizationCodeUnreadable({ details: { problem: value.summary } });
  }
  const { query } = value;
  return {
    id: row.id,
    hash,
    client: query.client_id,
    person: value.userId,
    session: value.sessionId,
    redirectUri: query.redirect_uri,
    scopes: query.scope?.split(' ').filter((scope) => scope !== '') ?? [],
    resources: value.resource ?? query.resource ?? [],
    codeChallenge: query.code_challenge,
    codeChallengeMethod: query.code_challenge_method,
    consentReference: value.referenceId,
    expiresAt: new Date(row.expiresAt),
  };
}

/**
 * The codes oauth-provider's authorize stores, read and spent as its own token endpoint does:
 * through better-auth's internal adapter, which joins a running transaction.
 */
export function authorizationCodesOf(
  { internalAdapter }: Pick<AuthContext, 'internalAdapter'>,
  hashCode: (code: string) => Promise<string>,
): PuniAuthorizationCodeRepository {
  return {
    hashOf: hashCode,
    async byCode(code) {
      const hash = await hashCode(code);
      const row = await internalAdapter.findVerificationValue(hash);
      return row === null ? undefined : readCode(row, hash);
    },
    async consume(code) {
      const hash = await hashCode(code);
      const row = await internalAdapter.consumeVerificationValue(hash);
      return row === null ? undefined : readCode(row, hash);
    },
  };
}
