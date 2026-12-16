import { type } from 'arktype';
import { decodeProtectedHeader, errors, importJWK, type JWTPayload, jwtVerify } from 'jose';
import { describeCause } from '@puni-monorepo/shared-failures';
import {
  isTargetWithin,
  type PuniPermission,
  type PuniSubProfile,
  type PuniTarget,
} from '@puni-monorepo/user-platform-domain';
import type {
  PuniClock,
  PuniIntrospection,
  PuniIntrospectionClient,
  PuniJwksSource,
  PuniPublicJwk,
} from '@puni-monorepo/user-platform-ports';
import { checkDpopProof, type PuniProofMemory } from './dpop-proof';
import { PuniCacheWindowRefused } from './failures';
import {
  createIntrospectionCache,
  introspectWithin,
  type PuniIntrospectionCache,
} from './introspection-cache';

export interface PuniVerifierOptions {
  readonly jwksSource: PuniJwksSource;
  readonly introspectionClient: PuniIntrospectionClient;
  readonly clock: PuniClock;
  /** PUNI_AUTH_URL, the issuer of every token. */
  readonly issuer: string;
  /** The one audience this server's tokens name; DPoP proofs are made for its origin. */
  readonly resource: string;
  /** The bearer-MCP list: the resources that take an agent token bound to no key. */
  readonly bearerMcpResources: readonly string[];
  /** 2000 where absent, and never more. */
  readonly cacheMilliseconds?: number;
}

export interface PuniVerifier {
  readonly options: PuniVerifierOptions;
  readonly introspections: PuniIntrospectionCache;
  readonly proofs: PuniProofMemory;
}

/** What `verifyRequest` reads of a request; a fetch `Request` is one. */
export interface PuniPresentedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Headers;
  /** The nonce the server gave for the DPoP proof, where it gives one, as the gateway does. */
  readonly dpopNonce?: string | undefined;
}

export type PuniVerifierRefusalReason =
  | 'invalid-token'
  | 'wrong-audience'
  | 'dpop-required'
  | 'grant-inactive'
  | 'not-permitted'
  | 'auth-unavailable';

type PuniActiveIntrospection = Extract<PuniIntrospection, { readonly active: true }>;

export type PuniVerification =
  | {
      readonly principal: {
        readonly sub: string;
        readonly subProfile: PuniSubProfile;
        readonly person: string;
        readonly organization: string;
      };
      readonly grant: PuniActiveIntrospection['grant'] &
        Pick<PuniActiveIntrospection, 'effective' | 'family'>;
    }
  | {
      readonly refusal: {
        readonly reason: PuniVerifierRefusalReason;
        readonly detail: string;
        readonly cause?: unknown;
      };
    };

const mostCacheMilliseconds = 2000;

export function createVerifier(options: PuniVerifierOptions): PuniVerifier {
  const { cacheMilliseconds = mostCacheMilliseconds } = options;
  const isWithinLimit = cacheMilliseconds >= 0 && cacheMilliseconds <= mostCacheMilliseconds;
  if (!Number.isInteger(cacheMilliseconds) || !isWithinLimit) {
    throw new PuniCacheWindowRefused({ details: { milliseconds: cacheMilliseconds } });
  }
  return {
    options,
    introspections: createIntrospectionCache(cacheMilliseconds),
    proofs: { expiries: new Map(), nextSweepAt: 0 },
  };
}

const refused = (reason: PuniVerifierRefusalReason, detail: string, cause?: unknown) => ({
  refusal: { reason, detail, ...(cause !== undefined && { cause }) },
});

type PuniRefusal = ReturnType<typeof refused>;

/** The claims a resource server trusts; `act` is advisory, so none is read. */
const trustedClaims = type({
  sub: 'string > 0',
  sub_profile: "'user' | 'ai_agent'",
  aud: 'string | string[]',
  puni_grant: 'string > 0',
  'cnf?': { jkt: 'string > 0' },
});

type PuniTrustedClaims = typeof trustedClaims.infer;

const algorithmOf = (key: PuniPublicJwk) => (key.kty === 'OKP' ? 'EdDSA' : 'ES256');

function presentedTokenOf(headers: Headers) {
  const match = /^(Bearer|DPoP) +([\w.~+/-]+=*)$/iu.exec(headers.get('authorization') ?? '');
  if (match === null) return undefined;
  const [, scheme = '', token = ''] = match;
  return { isDpop: scheme.toLowerCase() === 'dpop', token };
}

async function signedClaimsOf(
  { options }: PuniVerifier,
  token: string,
): Promise<{ readonly claims: JWTPayload } | PuniRefusal> {
  let keyId: string | undefined;
  try {
    keyId = decodeProtectedHeader(token).kid;
  } catch (cause) {
    return refused('invalid-token', `the token has no readable header: ${describeCause(cause)}`);
  }
  if (keyId === undefined) return refused('invalid-token', 'the token names no signing key');
  let key: PuniPublicJwk | undefined;
  try {
    key = await options.jwksSource.keyOf(keyId);
  } catch (cause) {
    return refused('auth-unavailable', "auth's signing keys could not be read", cause);
  }
  if (key === undefined) return refused('invalid-token', 'the token is signed by no key of auth');
  const algorithm = algorithmOf(key);
  try {
    const { payload } = await jwtVerify(token, await importJWK(key, algorithm), {
      issuer: options.issuer,
      typ: 'at+jwt',
      algorithms: [algorithm],
      currentDate: options.clock.now(),
      requiredClaims: ['exp'],
    });
    return { claims: payload };
  } catch (cause) {
    if (!(cause instanceof errors.JOSEError)) throw cause;
    return refused('invalid-token', `the token is refused: ${cause.message}`);
  }
}

/** Signature, issuer, expiry, the one audience, `sub_profile`, and the binding to a key. */
async function checkLocally(
  verifier: PuniVerifier,
  request: PuniPresentedRequest,
): Promise<{ readonly token: string; readonly claims: PuniTrustedClaims } | PuniRefusal> {
  const { resource, bearerMcpResources, clock } = verifier.options;
  const presented = presentedTokenOf(request.headers);
  if (presented === undefined) {
    return refused('invalid-token', 'the request carries no Bearer or DPoP access token');
  }
  const { token, isDpop } = presented;
  const signed = await signedClaimsOf(verifier, token);
  if ('refusal' in signed) return signed;
  const claims = trustedClaims(signed.claims);
  if (claims instanceof type.errors) return refused('invalid-token', claims.summary);
  if (claims.aud !== resource) {
    return refused('wrong-audience', `the token is for ${String(claims.aud)}, not ${resource}`);
  }
  if (claims.cnf === undefined) {
    if (isDpop) return refused('invalid-token', 'a token bound to no key is presented as DPoP');
    if (claims.sub_profile === 'ai_agent' && !bearerMcpResources.includes(resource)) {
      return refused('dpop-required', `${resource} takes no agent token bound to no key`);
    }
    return { token, claims };
  }
  if (!isDpop) return refused('dpop-required', 'a token bound to a key is presented as Bearer');
  const problem = await checkDpopProof(verifier.proofs, {
    proof: request.headers.get('dpop') ?? undefined,
    method: request.method,
    address: `${new URL(resource).origin}${new URL(request.url).pathname}`,
    accessToken: token,
    thumbprint: claims.cnf.jkt,
    nonce: request.dpopNonce,
    now: clock.now(),
  });
  return problem === undefined ? { token, claims } : refused('dpop-required', problem);
}

/** Whether auth's answer is of the token's own principal and grant, and that grant lives. */
function judgeIntrospection(
  introspection: PuniIntrospection,
  claims: PuniTrustedClaims,
  now: Date,
): PuniActiveIntrospection | PuniRefusal {
  if (!introspection.active) return refused('grant-inactive', 'auth answers the token inactive');
  const { sub, subProfile, grant, family } = introspection;
  if (sub !== claims.sub || subProfile !== claims.sub_profile || grant.id !== claims.puni_grant) {
    const named = `${claims.sub} (${claims.sub_profile}) of ${claims.puni_grant}`;
    const answered = `${sub} (${subProfile}) of ${grant.id}`;
    return refused('invalid-token', `the token names ${named}, auth's grant ${answered}`);
  }
  if (grant.state !== 'active' || family?.state === 'revoked' || grant.expiresAt <= now) {
    return refused('grant-inactive', `the grant ${grant.id} or its family has ended`);
  }
  return introspection;
}

/**
 * Whether the request's access token lets its principal take `permission` on `target`, here. The
 * token is checked locally, then auth's introspection of it, asked anew once the cache window of at
 * most 2 s has passed, decides: the grant lives, its principal is the token's, and its effective
 * permissions and targets, which auth computed, cover the action. A refusal names its reason. Where
 * auth gives no answer and no answer of the window stands, the request is refused
 * (`auth-unavailable`): it fails closed. Authority comes from the trusted claims and introspection
 * alone, never from `act`.
 */
export async function verifyRequest(
  verifier: PuniVerifier,
  request: PuniPresentedRequest,
  permission: PuniPermission,
  target: PuniTarget,
): Promise<PuniVerification> {
  const local = await checkLocally(verifier, request);
  if ('refusal' in local) return local;
  const { introspectionClient: client, clock } = verifier.options;
  const now = clock.now();
  let introspection: PuniIntrospection;
  try {
    const asked = { client, token: local.token, now: now.getTime() };
    introspection = await introspectWithin(verifier.introspections, asked);
  } catch (cause) {
    return refused('auth-unavailable', 'auth did not answer the introspection', cause);
  }
  const judged = judgeIntrospection(introspection, local.claims, now);
  if ('refusal' in judged) return judged;
  const { sub, subProfile, grant, family, effective } = judged;
  if (!effective.permissions.includes(permission)) {
    return refused('not-permitted', `the grant ${grant.id} lacks the permission ${permission}`);
  }
  if (!effective.targets.some((container) => isTargetWithin(target, container))) {
    return refused('not-permitted', `the grant ${grant.id} does not cover ${target}`);
  }
  const { person, organization } = grant;
  return {
    principal: { sub, subProfile, person, organization },
    grant: { ...grant, effective, family },
  };
}
