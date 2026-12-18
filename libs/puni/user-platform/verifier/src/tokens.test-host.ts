import {
  base64url,
  calculateJwkThumbprint,
  exportJWK,
  generateKeyPair,
  type JWTPayload,
  SignJWT,
} from 'jose';
import type { PuniTarget } from '@puni-monorepo/user-platform-domain';
import type {
  PuniIntrospection,
  PuniIntrospectionClient,
  PuniJwksSource,
  PuniPublicJwk,
} from '@puni-monorepo/user-platform-ports';

export const issuer = 'http://auth.example.test';
export const resource = 'https://notes.example.test/mcp';
const organization = 'org_acme';
const grantId = 'grant_delegation';
const keyId = 'auth-key-1';

/** Auth's signing key, which its key set publishes under `keyId`. */
export async function createSigningKey() {
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { extractable: true });
  const publicJwk = (await exportJWK(publicKey)) as PuniPublicJwk;
  const reads: string[] = [];
  const jwksSource: PuniJwksSource = {
    keyOf(asked) {
      reads.push(asked);
      return Promise.resolve(asked === keyId ? publicJwk : undefined);
    },
  };
  return { privateKey, publicJwk, jwksSource, reads };
}

type PuniSigningKey = Awaited<ReturnType<typeof createSigningKey>>;

/** A client's DPoP key, with its RFC 7638 thumbprint as `cnf.jkt` names it. */
export async function createProofKey() {
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
  const publicJwk = await exportJWK(publicKey);
  return { privateKey, publicJwk, thumbprint: await calculateJwkThumbprint(publicJwk) };
}

type PuniProofKey = Awaited<ReturnType<typeof createProofKey>>;

/** The claims `mint` writes for a delegation of Ada's to the notes agent, at `nowSeconds`. */
export function delegationClaims(nowSeconds: number, more: JWTPayload = {}): JWTPayload {
  return {
    iss: issuer,
    sub: 'agent_notes',
    sub_profile: 'ai_agent',
    aud: resource,
    iat: nowSeconds,
    exp: nowSeconds + 300,
    scope: 'mcp:read',
    client_id: 'notes-client',
    org_id: organization,
    puni_grant: grantId,
    puni_fence: 3,
    act: { sub: 'person_ada' },
    ...more,
  };
}

/**
 * Signs `claims` as auth's access token. With `act: 'stripped'` the token is the same but for its
 * `act`, which a resource server must not need.
 */
export function signAccessToken(
  { privateKey }: Pick<PuniSigningKey, 'privateKey'>,
  claims: JWTPayload,
  {
    act = 'kept',
    header = {},
  }: { readonly act?: 'kept' | 'stripped'; readonly header?: Record<string, string> } = {},
): Promise<string> {
  const kept = Object.entries(claims).filter(([name]) => act === 'kept' || name !== 'act');
  return new SignJWT(Object.fromEntries(kept))
    .setProtectedHeader({ alg: 'EdDSA', typ: 'at+jwt', kid: keyId, ...header })
    .sign(privateKey);
}

async function tokenHashOf(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return base64url.encode(new Uint8Array(digest));
}

/** A DPoP proof by `key` over `token`, for `method` at `address`, made at `nowSeconds`. */
export async function signProof(
  key: Pick<PuniProofKey, 'privateKey' | 'publicJwk'>,
  {
    token,
    method = 'POST',
    address = resource,
    nowSeconds,
    claims = {},
  }: {
    readonly token: string;
    readonly method?: string;
    readonly address?: string;
    readonly nowSeconds: number;
    readonly claims?: JWTPayload;
  },
): Promise<string> {
  return new SignJWT({
    htm: method,
    htu: address,
    jti: crypto.randomUUID(),
    ath: await tokenHashOf(token),
    ...claims,
  })
    .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk: key.publicJwk })
    .setIssuedAt(nowSeconds)
    .sign(key.privateKey);
}

export function createManualClock(start: Date) {
  let now = start.getTime();
  return {
    clock: { now: () => new Date(now) },
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
    nowSeconds: () => Math.floor(now / 1000),
  };
}

/** Auth's answer for a live delegation of Ada's to the notes agent. */
export function activeIntrospection(expiresAt: Date): PuniIntrospection {
  return {
    active: true,
    sub: 'agent_notes',
    subProfile: 'ai_agent',
    grant: {
      id: grantId,
      kind: 'delegation',
      state: 'active',
      person: 'person_ada',
      organization,
      chain: [],
      version: 3,
      expiresAt,
    },
    family: { state: 'active' },
    effective: {
      permissions: ['mcp-tool.read'],
      targets: [`org:${organization}/mcp:notes` as PuniTarget],
    },
  };
}

/** Answers with `answer`, which a test may change, and counts the questions by token. */
export function createIntrospectionStub(first: () => Promise<PuniIntrospection>) {
  const asked: string[] = [];
  let answer = first;
  const client: PuniIntrospectionClient = {
    introspect(token) {
      asked.push(token);
      return answer();
    },
  };
  return {
    client,
    asked,
    answerWith: (next: () => Promise<PuniIntrospection>) => {
      answer = next;
    },
  };
}
